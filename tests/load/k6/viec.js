// Việc của từng loại người dùng. Mỗi việc kiểm cả nội dung trả về, không chỉ mã trạng thái.
import { check } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Trend } from 'k6/metrics';
import { api, banDoc, chuDe, goc, isbn, maVach, taiLieu, tokenBanDoc, tokenThuThu } from './chung.js';

const trangDau = new Trend('trang_dau', true);

const ngau = (ds) => ds[Math.floor(Math.random() * ds.length)];
const json = (res) => { try { return res.json(); } catch (_) { return null; } };
const khongDau = (chu) => chu.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
const xacThuc = (token) => ({ authorization: `Bearer ${token}` });
const the = (loai, name, headers) => ({ headers, tags: { loai, name } });
const chu = (doan) => doan.map((d) => d.text).join('');

// ---------------------------------------------------------------- tìm kiếm
export function timKiem() {
  const loai = Math.random();
  const chuDeChon = ngau(chuDe);
  // 3 trên 10 lượt là người đã đăng nhập: tìm thêm trong toàn văn được đọc.
  const headers = Math.random() < 0.3 ? xacThuc(ngau(tokenBanDoc)) : {};
  let query;
  let soIsbn = null;
  if (loai < 0.4) query = `q=${encodeURIComponent(chuDeChon)}`;
  else if (loai < 0.6) query = `q=${encodeURIComponent(khongDau(chuDeChon))}`;
  else if (loai < 0.75) query = `q=${encodeURIComponent(chuDeChon)}&kind=book&period=recent`;
  else if (loai < 0.85) query = `q=${encodeURIComponent(`giáo trình ${chuDeChon}`)}&page=2`;
  else if (loai < 0.9) query = 'sort=newest';
  else {
    soIsbn = ngau(isbn);
    query = `q=${soIsbn[0]}`;
  }
  const res = http.get(`${api}/v1/search?${query}`, the('tim_kiem', 'GET /v1/search', headers));
  const body = json(res);
  check(res, {
    'tìm: 200': (r) => r.status === 200,
    'tìm: chạy trên OpenSearch, không phải chế độ dự phòng': () => !!body && (body.mode === 'full' || body.mode === 'loose'),
    'tìm: có kết quả': () => !!body && body.total > 0 && body.results.length > 0,
    'tìm: đúng nội dung': () => {
      if (!body || !body.results || !body.results.length) return false;
      if (soIsbn) return body.results[0].id === soIsbn[1];
      // Trang 2 và danh sách mới nhất không buộc nhan đề chứa đúng chủ đề (khớp ở tóm tắt cũng đúng).
      if (loai >= 0.75) return loai >= 0.85 || (body.page === 2 && body.total > 20);
      const tim = khongDau(chuDeChon);
      // Trang đầu có ít nhất một nhan đề chứa đúng chủ đề đang tìm.
      return body.results.some((r) => khongDau(chu(r.title)).includes(tim));
    },
  });
}

export function goiY() {
  const chuDeChon = ngau(chuDe);
  const res = http.get(`${api}/v1/search/suggest?q=${encodeURIComponent(`giáo trình ${chuDeChon.slice(0, 4)}`)}`,
    the('goi_y', 'GET /v1/search/suggest'));
  const body = json(res);
  check(res, { 'gợi ý: có gợi ý': (r) => r.status === 200 && !!body && body.suggestions.length > 0 });
}

export function xemBieuGhi() {
  const [, id] = ngau(isbn);
  const res = http.get(`${api}/v1/instances/${id}`, the('bieu_ghi', 'GET /v1/instances/:id'));
  const body = json(res);
  check(res, { 'biểu ghi: đúng tài liệu': (r) => r.status === 200 && !!body && body.id === id });
}

// ---------------------------------------------------------------- quầy mượn trả
/** Một thủ thư quét thẻ, cho mượn một cuốn rồi nhận trả đúng cuốn đó: hai giao dịch. */
export function muonTra() {
  const i = exec.scenario.iterationInTest; // mỗi lượt một cuốn khác nhau, hai quầy không giành nhau
  const barcode = maVach[i % maVach.length];
  const [personId, maSv] = banDoc[i % banDoc.length];
  const headers = { ...xacThuc(tokenThuThu[i % tokenThuThu.length]), 'content-type': 'application/json' };

  const hoSo = http.get(`${api}/v1/circulation/patrons/${personId}`, the('ho_so', 'GET /v1/circulation/patrons/:id', headers));
  const nguoi = json(hoSo);
  check(hoSo, { 'quầy: đúng hồ sơ bạn đọc': (r) => r.status === 200 && !!nguoi && nguoi.person.code === maSv });

  const muon = http.post(`${api}/v1/circulation/checkouts`, JSON.stringify({ personId, barcode }),
    the('muon_tra', 'POST /v1/circulation/checkouts', headers));
  const luot = json(muon);
  const daMuon = check(muon, {
    'mượn: tạo lượt mới đúng cuốn': (r) => r.status === 201 && !!luot && luot.already === false && luot.loan.barcode === barcode,
  });

  const tra = http.post(`${api}/v1/circulation/checkins`, JSON.stringify({ barcode }),
    the('muon_tra', 'POST /v1/circulation/checkins', headers));
  const ketQua = json(tra);
  if (daMuon) {
    check(tra, {
      'trả: đúng cuốn, không phạt': (r) => r.status === 200 && !!ketQua && ketQua.returned === true && ketQua.barcode === barcode && ketQua.fine === 0,
    });
  }
}

// ---------------------------------------------------------------- đọc tài liệu số
/** Giống trình đọc (apps/web/src/lib/reading-session.ts): xin vé, mở ở tên miền phát tệp, PDF.js lấy cuối tệp rồi đầu tệp. */
export function moTaiLieu() {
  const objectId = ngau(taiLieu);
  const token = ngau(tokenBanDoc);
  const jsonHeaders = { ...xacThuc(token), 'content-type': 'application/json' };
  const batDau = Date.now();

  const phien = http.post(`${api}/v1/read-sessions`, JSON.stringify({ objectId }), the('phien_doc', 'POST /v1/read-sessions', jsonHeaders));
  const mo = json(phien);
  if (!check(phien, { 'đọc: được cấp vé': (r) => r.status === 200 && !!mo && mo.allow === true && !!mo.session })) return;
  const { ticket, mediaUrl } = mo.session;
  const headers = { ...xacThuc(ticket), origin: goc };

  const cua = http.post(`${mediaUrl}/v1/open`, null, the('media', 'POST media /v1/open', headers));
  const tep = json(cua);
  const cookie = cua.cookies.unilib_media;
  if (!check(cua, { 'đọc: gateway mở tệp, gắn cookie': (r) => r.status === 200 && !!tep && tep.size > 0 && tep.pages === 20 && !!cookie })) return;

  const DAI = 256 * 1024; // rangeChunkSize của trình đọc
  const lay = (tu, den) => http.get(`${mediaUrl}/v1/content`, {
    headers: { ...headers, range: `bytes=${tu}-${den}` },
    cookies: { unilib_media: { value: cookie[0].value, replace: true } },
    responseType: 'binary',
    tags: { loai: 'media', name: 'GET media /v1/content' },
  });
  const ascii = (res, tu, dai) => String.fromCharCode.apply(null, new Uint8Array(res.body, tu, dai));
  const dung = (res, tu, den) => res.status === 206 && !!res.body && res.body.byteLength === den - tu + 1
    && res.headers['Content-Range'] === `bytes ${tu}-${den}/${tep.size}`;

  const tuCuoi = Math.floor((tep.size - 1) / DAI) * DAI;
  const cuoi = lay(tuCuoi, tep.size - 1);
  const okCuoi = check(cuoi, {
    'đọc: cuối tệp đúng dải, có %%EOF': (r) => dung(r, tuCuoi, tep.size - 1)
      && ascii(r, Math.max(0, r.body.byteLength - 16), Math.min(16, r.body.byteLength)).includes('%%EOF'),
  });
  const denDau = Math.min(DAI, tep.size) - 1;
  const dau = lay(0, denDau);
  const okDau = check(dau, { 'đọc: đầu tệp đúng dải, là PDF': (r) => dung(r, 0, denDau) && ascii(r, 0, 5) === '%PDF-' });
  if (okCuoi && okDau) trangDau.add(Date.now() - batDau);

  const dong = http.post(`${api}/v1/read-sessions/close`, JSON.stringify({ ticket }), the('phien_doc', 'POST /v1/read-sessions/close', jsonHeaders));
  check(dong, { 'đọc: đóng phiên': (r) => r.status === 200 });
}
