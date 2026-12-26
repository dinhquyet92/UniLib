"""Bộ xử lý PDF cách ly của UniLib (docs/16-ocr-toan-van.md).

Chạy trong container dùng một lần, không mạng. Nhận một tệp PDF ở stdin, trả ở stdout:
một dòng JSON (báo cáo), rồi đúng `pdfBytes` byte của tệp kết quả nếu báo cáo có `ok: true`.
Mọi chữ khác ghi ra stderr. Lỗi của chính tệp (hỏng, có mật khẩu, không gỡ hết được) là báo
cáo `ok: false` với mã `problem`, thoát 0. Lỗi khác thoát khác 0 để worker thử lại.

  clean  gỡ mã JavaScript, tệp đính kèm, hành động tự chạy, biểu mẫu XFA, đa phương tiện; dựng
         lại tệp bằng qpdf; đọc chữ từng trang.
  ocr    nhận dạng chữ tiếng Việt cho các trang chưa có chữ, rồi đọc lại chữ từng trang.
  render dựng từng trang thành ảnh WebP và đọc mục lục (docs/dac-ta/bao-ve-noi-dung.md, mục 4.3). Báo cáo có
         `pages` là danh sách {page, width, height, bytes}, `outline`, và `pdfBytes` là tổng byte của các khối ảnh
         nối nhau theo thứ tự trang sau dòng báo cáo.
"""

import argparse
import io
import json
import os
import re
import subprocess
import sys
import threading
import unicodedata

import pikepdf
import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_c

WORK = os.environ.get('TMPDIR', '/tmp')
# Trang có ít hơn chừng này chữ cái coi như chưa có lớp chữ: số trang hay dấu mộc in sẵn trên bản quét không đủ để tìm.
MIN_LETTERS = 25
MAX_PAGE_CHARS = 20_000
IMAGE = pdfium_c.FPDF_PAGEOBJ_IMAGE

# Hành động được giữ: nhảy tới trang trong tệp, mở liên kết web, lệnh đặt tên (trang sau, trang trước).
SAFE_ACTIONS = {'/GoTo', '/URI', '/Named'}
SAFE_SCHEMES = ('http://', 'https://', 'mailto:')
DROPPED_ANNOTATIONS = {
    '/FileAttachment': 'attachments', '/RichMedia': 'media', '/Movie': 'media',
    '/Sound': 'media', '/Screen': 'media', '/3D': 'media',
}
NAME_TREES = {
    '/JavaScript': 'javascript', '/EmbeddedFiles': 'attachments',
    '/AlternatePresentations': 'media', '/Renditions': 'media',
}


class FileProblem(Exception):
    """Lỗi của chính tệp: báo cho thủ thư, không thử lại."""


def log(*parts):
    print(*parts, file=sys.stderr, flush=True)


def receive(limit):
    path = os.path.join(WORK, 'vao.pdf')
    size = 0
    with open(path, 'wb') as out:
        while chunk := sys.stdin.buffer.read(1 << 20):
            size += len(chunk)
            if size > limit:
                raise FileProblem('too_large')
            out.write(chunk)
    if size == 0:
        raise FileProblem('broken')
    return path


def answer(report, pdf_path=None):
    out = sys.stdout.buffer
    if pdf_path:
        report['pdfBytes'] = os.path.getsize(pdf_path)
    out.write(json.dumps(report, ensure_ascii=False).encode('utf-8') + b'\n')
    if pdf_path:
        with open(pdf_path, 'rb') as source:
            while chunk := source.read(1 << 20):
                out.write(chunk)
    out.flush()


# ------------------------------------------------------------------ làm sạch

class Cleaner:
    """Đi qua toàn bộ đồ thị đối tượng. fix=False chỉ đếm, để kiểm lại bản đã làm sạch."""

    def __init__(self, fix):
        self.fix = fix
        self.found = {}
        self.seen = set()

    def note(self, kind):
        self.found[kind] = self.found.get(kind, 0) + 1

    def run(self, pdf):
        root = pdf.Root
        names = root.get('/Names')
        if isinstance(names, pikepdf.Dictionary):
            for key, kind in NAME_TREES.items():
                if key in names:
                    self.note(kind)
                    if self.fix:
                        del names[key]
        for key, kind in (('/OpenAction', 'actions'), ('/Collection', 'attachments')):
            value = root.get(key)
            # OpenAction là mảng thì chỉ là trang mở đầu, không chạy gì.
            if value is not None and not (key == '/OpenAction' and isinstance(value, pikepdf.Array)):
                self.note(kind)
                if self.fix:
                    del root[key]
        form = root.get('/AcroForm')
        if isinstance(form, pikepdf.Dictionary):
            if '/XFA' in form:
                self.drop(form, '/XFA', 'forms')
                if self.fix and '/NeedsRendering' in form:
                    del form['/NeedsRendering']
        for page in pdf.pages:
            annots = page.obj.get('/Annots')
            if isinstance(annots, pikepdf.Array):
                keep = []
                for annot in annots:
                    subtype = annot.get('/Subtype') if isinstance(annot, pikepdf.Dictionary) else None
                    kind = DROPPED_ANNOTATIONS.get(str(subtype)) if subtype is not None else None
                    if kind:
                        self.note(kind)
                    else:
                        keep.append(annot)
                if self.fix and len(keep) != len(annots):
                    page.obj['/Annots'] = pikepdf.Array(keep)
        self.walk(pdf.trailer)
        return self.found

    def walk(self, value):
        stack = [value]
        while stack:
            item = stack.pop()
            if isinstance(item, (pikepdf.Dictionary, pikepdf.Stream, pikepdf.Array)) and item.is_indirect:
                key = item.objgen
                if key in self.seen:
                    continue
                self.seen.add(key)
            if isinstance(item, pikepdf.Array):
                stack.extend(item)
            elif isinstance(item, (pikepdf.Dictionary, pikepdf.Stream)):
                dictionary = item.stream_dict if isinstance(item, pikepdf.Stream) else item
                self.visit(dictionary)
                for name in list(dictionary.keys()):
                    if name not in ('/Parent', '/P'):  # đi ngược lên cây, đã thăm
                        stack.append(dictionary[name])

    def drop(self, dictionary, key, kind):
        self.note(kind)
        if self.fix:
            del dictionary[key]

    def visit(self, d):
        if '/AA' in d:
            self.drop(d, '/AA', 'actions')
        if '/JS' in d:
            self.drop(d, '/JS', 'javascript')
        if str(d.get('/Type')) == '/Filespec':
            for key in ('/EF', '/RF'):
                if key in d:
                    self.drop(d, key, 'attachments')
        action = d.get('/A')
        if isinstance(action, pikepdf.Dictionary):
            kind = str(action.get('/S'))
            if kind not in SAFE_ACTIONS:
                self.drop(d, '/A', 'javascript' if kind == '/JavaScript' else 'actions')
            elif kind == '/URI' and not str(action.get('/URI', '')).lower().startswith(SAFE_SCHEMES):
                self.drop(d, '/A', 'actions')
            elif '/Next' in action:
                self.drop(action, '/Next', 'actions')


def clean(source, target):
    try:
        pdf = pikepdf.open(source)
    except pikepdf.PasswordError as error:
        raise FileProblem('password') from error
    except pikepdf.PdfError as error:
        log('Không mở được:', error)
        raise FileProblem('broken') from error
    with pdf:
        removed = Cleaner(fix=True).run(pdf)
        pdf.remove_unreferenced_resources()
        # qpdf viết lại toàn bộ: bảng xref mới, chỉ những đối tượng còn được trỏ tới, không mật khẩu.
        # Không tuyến tính hoá: trình đọc xin từng dải theo trang, và cách xếp đó đổi thứ tự byte mà không có lợi gì.
        pdf.save(target, compress_streams=True,
                 object_stream_mode=pikepdf.ObjectStreamMode.generate, fix_metadata_version=True)
    with pikepdf.open(target) as again:
        left = Cleaner(fix=False).run(again)
    if left:
        log('Còn sót sau khi làm sạch:', left)
        raise FileProblem('still_active')
    return removed


# ------------------------------------------------------------------ chữ từng trang

# ------------------------------------------------------------------ ảnh nhận diện

# Cỡ lớn nhất (rộng, cao) và định dạng ra của từng loại.
PICTURES = {'logo': (600, 200, 'PNG'), 'favicon': (180, 180, 'PNG'), 'hero': (1920, 800, 'WEBP')}
MAX_PIXELS = 40_000_000


def picture(source, target, kind):
    """Vẽ lại thành ảnh điểm mới: mã trong SVG, siêu dữ liệu và phần thừa trong tệp đều không còn."""
    from PIL import Image
    width, height, fmt = PICTURES[kind]
    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    with open(source, 'rb') as file:
        data = file.read()
    if data.startswith((b'\x89PNG', b'\xff\xd8\xff', b'RIFF')):
        drawn = source
    else:
        drawn = os.path.join(WORK, 've.png')
        # Đọc từ stdin nên SVG không có địa chỉ gốc để nạp tệp hay liên kết ngoài.
        result = subprocess.run(['rsvg-convert', '--width', str(width), '--height', str(height), '--keep-aspect-ratio',
                                 '--format', 'png', '--output', drawn], input=data, capture_output=True)
        if result.returncode != 0:
            log(result.stderr[-2000:])
            raise FileProblem('broken')
    try:
        with Image.open(drawn, formats=['PNG', 'JPEG', 'WEBP']) as image:
            if image.width * image.height > MAX_PIXELS:
                raise FileProblem('too_large')
            clean_copy = image.convert('RGBA')
    except Image.DecompressionBombError:
        raise FileProblem('too_large')
    except (OSError, SyntaxError, ValueError):
        raise FileProblem('broken')
    clean_copy.thumbnail((width, height))
    clean_copy.save(target, fmt)
    return clean_copy.size, f'image/{fmt.lower()}'


def tidy(text):
    text = unicodedata.normalize('NFC', text)
    text = re.sub(r'(\w)-\r?\n(\w)', r'\1\2', text)          # từ bị ngắt dòng bằng gạch nối
    text = re.sub(r'[\x00-\x08\x0b-\x1f\x7f\ufffe\uffff]', ' ', text)
    text = re.sub(r'\s+', ' ', text).strip()
    return text[:MAX_PAGE_CHARS]


def letters(text):
    return sum(1 for ch in text if ch.isalpha())


def read_text(path):
    """Chữ của từng trang, và các trang (đánh số từ 1) cần nhận dạng: ít chữ mà có ảnh."""
    try:
        document = pdfium.PdfDocument(path)
    except pdfium.PdfiumError as error:
        raise FileProblem('broken') from error
    pages, missing = [], []
    try:
        for index in range(len(document)):
            page = document[index]
            try:
                textpage = page.get_textpage()
                text = tidy(textpage.get_text_bounded())
                textpage.close()
                pages.append(text)
                # Trang bìa, trang trắng chỉ có vài chữ thì không cần: không có ảnh thì không có gì để đọc.
                if letters(text) < MIN_LETTERS and any(True for _ in page.get_objects(filter=[IMAGE], max_depth=3)):
                    missing.append(index + 1)
            finally:
                page.close()
    finally:
        document.close()
    return pages, missing


# ------------------------------------------------------------------ OCR

def tesseract_version():
    try:
        first = subprocess.run(['tesseract', '--version'], capture_output=True, text=True, timeout=30).stdout.split('\n')[0]
        return first.strip() or 'tesseract'
    except (OSError, subprocess.TimeoutExpired):
        return 'tesseract'


def ocr(source, target, wanted, args):
    command = [
        sys.executable, '-I', '-m', 'ocrmypdf',
        '--language', 'vie+eng', '--mode', 'redo', '--pages', ','.join(str(n) for n in wanted),
        '--output-type', 'pdf', '--rasterizer', 'pypdfium', '--optimize', '0',
        '--jobs', str(args.jobs), '--tesseract-timeout', str(args.page_timeout),
        '--skip-big', str(args.skip_big), '--invalidate-digital-signatures',
        '--fast-web-view', '0', '--no-progress-bar', '--quiet',
        source, target,
    ]
    result = subprocess.run(command, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    if result.returncode != 0:
        log(result.stderr[-4000:])
        # 2: tệp vào sai; 4: tệp ra hỏng; 8: tệp có mật khẩu. Còn lại là lỗi máy, để worker quyết.
        if result.returncode in (2, 4, 8):
            raise FileProblem('ocr_failed')
        raise RuntimeError(f'ocrmypdf thoát mã {result.returncode}')


# ------------------------------------------------------------------ dựng ảnh trang

RENDER_WIDTH = 1240
# Trang cao hơn 3 lần rộng (cuộn dài, bản vẽ) thì giới hạn chiều cao, để ảnh không phình.
RENDER_MAX_HEIGHT = 3 * RENDER_WIDTH
RENDER_QUALITY = 78
OUTLINE_MAX_ITEMS = 500
OUTLINE_MAX_DEPTH = 4
OUTLINE_TITLE = 200


def outline_of(document, pages):
    """Mục lục dạng cây {title, page, children}. Mục không rõ trang thì bỏ, con của nó nối lên mục cha còn lại."""
    roots, stack, count = [], [], 0
    try:
        for item in document.get_toc(max_depth=OUTLINE_MAX_DEPTH):
            if count >= OUTLINE_MAX_ITEMS:
                break
            while stack and stack[-1][0] >= item.level:
                stack.pop()
            dest = item.get_dest()
            index = dest.get_index() if dest is not None else None
            title = re.sub(r'\s+', ' ', re.sub(r'[\x00-\x1f\x7f]', ' ', unicodedata.normalize('NFC', item.get_title() or ''))).strip()[:OUTLINE_TITLE]
            if index is None or not 0 <= index < pages or not title or len(stack) >= OUTLINE_MAX_DEPTH:
                continue
            node = {'title': title, 'page': index + 1, 'children': []}
            (stack[-1][1]['children'] if stack else roots).append(node)
            stack.append((item.level, node))
            count += 1
    except pdfium.PdfiumError as error:
        log('Không đọc được mục lục:', error)
    return roots


def watchdog(seconds):
    """Một trang dựng quá lâu thì dừng cả tiến trình: lời gọi pdfium không ngắt được từ Python."""
    def expire():
        sys.stdout.buffer.write(json.dumps({'ok': False, 'problem': 'too_complex'}).encode('utf-8') + b'\n')
        sys.stdout.buffer.flush()
        os._exit(0)
    timer = threading.Timer(seconds, expire)
    timer.daemon = True
    timer.start()
    return timer


def render(source, target, args):
    from PIL import Image
    try:
        document = pdfium.PdfDocument(source)
    except pdfium.PdfiumError as error:
        raise FileProblem('broken') from error
    pages = []
    try:
        count = len(document)
        if count == 0:
            raise FileProblem('broken')
        if count > args.max_pages:
            raise FileProblem('too_large')
        with open(target, 'wb') as out:
            for index in range(count):
                timer = watchdog(args.render_timeout)
                try:
                    page = document[index]
                    try:
                        points_w, points_h = page.get_size()
                        if not (points_w > 0 and points_h > 0):
                            raise FileProblem('broken')
                        scale = RENDER_WIDTH / points_w
                        if points_h * scale > RENDER_MAX_HEIGHT:
                            scale = RENDER_MAX_HEIGHT / points_h
                        image = page.render(scale=scale, may_draw_forms=False).to_pil().convert('RGB')
                    except pdfium.PdfiumError as error:
                        log('Không dựng được trang', index + 1, error)
                        raise FileProblem('broken') from error
                    finally:
                        page.close()
                    buffer = io.BytesIO()
                    image.save(buffer, 'WEBP', quality=RENDER_QUALITY, method=4)
                finally:
                    timer.cancel()
                data = buffer.getvalue()
                out.write(data)
                pages.append({'page': index + 1, 'width': image.width, 'height': image.height, 'bytes': len(data)})
        outline = outline_of(document, count)
    finally:
        document.close()
    return pages, outline


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=['clean', 'ocr', 'image', 'render'])
    parser.add_argument('--kind', choices=list(PICTURES), default='logo')
    parser.add_argument('--max-bytes', type=int, default=400 * 1024 * 1024)
    parser.add_argument('--max-pages', type=int, default=2000, help='nhận dạng hay dựng tối đa chừng này trang')
    parser.add_argument('--jobs', type=int, default=1)
    parser.add_argument('--page-timeout', type=int, default=180)
    parser.add_argument('--render-timeout', type=int, default=60, help='dựng một trang quá chừng này giây thì bỏ cả tệp')
    parser.add_argument('--skip-big', type=float, default=100.0, help='bỏ qua trang lớn hơn chừng này megapixel')
    args = parser.parse_args()
    try:
        source = receive(args.max_bytes)
        target = os.path.join(WORK, 'ra.pdf')
        if args.mode == 'image':
            (width, height), media_type = picture(source, target, args.kind)
            answer({'ok': True, 'pages': 0, 'text': [], 'width': width, 'height': height, 'mediaType': media_type}, target)
        elif args.mode == 'render':
            pages, outline = render(source, target, args)
            answer({'ok': True, 'pages': pages, 'outline': outline}, target)
        elif args.mode == 'clean':
            removed = clean(source, target)
            text, missing = read_text(target)
            answer({'ok': True, 'pages': len(text), 'removed': removed, 'text': text, 'needOcr': missing}, target)
        else:
            _, missing = read_text(source)
            wanted = missing[:args.max_pages]
            if wanted:
                ocr(source, target, wanted, args)
            else:
                target = source
            text, _ = read_text(target)
            done = [n for n in wanted if letters(text[n - 1]) >= MIN_LETTERS]
            answer({
                'ok': True, 'pages': len(text), 'text': text, 'tried': len(wanted), 'recognised': len(done),
                'skipped': len(missing) - len(wanted), 'engine': f'{tesseract_version()}, vie+eng',
            }, target)
    except FileProblem as problem:
        answer({'ok': False, 'problem': str(problem)})


if __name__ == '__main__':
    main()
