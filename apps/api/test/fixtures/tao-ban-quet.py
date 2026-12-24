"""Sinh ban-quet.pdf cho bài thử OCR: hai trang chỉ có ảnh chữ tiếng Việt, không có lớp chữ.
Nội dung tự viết, không lấy từ tài liệu thật. Chạy lại khi cần đổi: python3 tao-ban-quet.py
(cần Pillow và phông DejaVu Serif)."""
import random
from PIL import Image, ImageDraw, ImageFilter, ImageFont

PAGES = [
    ['CHƯƠNG 1. MẠNG CẢM BIẾN KHÔNG DÂY', '',
     'Mạng cảm biến không dây gồm nhiều nút nhỏ đo nhiệt độ,',
     'độ ẩm của đất và gửi số liệu về trạm trung tâm. Trong',
     'nông nghiệp thông minh, người trồng lúa ở đồng bằng sông',
     'Cửu Long dùng số liệu này để quyết định thời điểm tưới.',
     'Nghiên cứu đề xuất giao thức tiết kiệm năng lượng cho',
     'các nút chạy bằng pin mặt trời.'],
    ['CHƯƠNG 2. THỰC NGHIỆM', '',
     'Thí nghiệm kéo dài ba vụ lúa tại tỉnh Đồng Tháp. Kết quả',
     'cho thấy lượng nước tưới giảm khoảng mười lăm phần trăm',
     'mà năng suất không đổi. Học viên Nguyễn Thị Hoà và giảng',
     'viên hướng dẫn đã kiểm tra lại toàn bộ dữ liệu đo.'],
]

random.seed(7)
font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf', 30)
bold = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf', 32)
images = []
for lines in PAGES:
    page = Image.new('L', (1240, 1754), 250)  # A4 ở 150 dpi
    draw = ImageDraw.Draw(page)
    y = 160
    for n, line in enumerate(lines):
        draw.text((110, y), line, fill=25, font=bold if n == 0 else font)
        y += 58
    for _ in range(1500):  # vết bẩn của máy quét
        x, y = random.randrange(1240), random.randrange(1754)
        page.putpixel((x, y), random.randrange(120, 220))
    images.append(page.rotate(0.4, fillcolor=250).filter(ImageFilter.GaussianBlur(0.6)))
images[0].save('ban-quet.pdf', save_all=True, append_images=images[1:], resolution=150, quality=70)
