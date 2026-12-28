# Rà soát UniLib: đủ chức năng tiêu chuẩn của thư viện số chưa

Ngày 2026-12-28, nhánh `develop` (1f312f6). Chỉ đọc code và grep, chưa chạy test, chưa chạy dịch vụ. Các ô "THIẾU" đã được kiểm lại bằng grep ở phiên chính (không thấy sitemap, robots, RSS, OpenAPI, serials, ORCID, request-a-copy, ILL, ghi `fixity_checked_at`, `citation_pdf_url`).

## Kết luận

UniLib mạnh ở lưu thông, luận văn, bảo vệ nội dung, đọc online/offline. Nhưng với mốc DSpace, Koha, FOLIO thì CHƯA đủ chức năng tiêu chuẩn. Thiếu rõ nhất: lớp "repository" (browse, SEO học thuật, OAI giàu định dạng, bảo quản số, đếm lượt tải), lớp ILS (serials, ILL, in nhãn, authority thật, bổ sung đủ chu trình, ERM), và bề mặt tích hợp chuẩn (OpenAPI, rate limit, SUSHI, SIP2 đủ lệnh). Pháp lý: thiếu luồng "Dữ liệu của tôi" và các yêu cầu của TT 53/2026.

## Nguồn đối chiếu

- OAI-PMH 2.0: https://www.openarchives.org/OAI/openarchivesprotocol.html
- Google Scholar inclusion: https://scholar.google.com/intl/en/scholar/inclusion.html
- DSpace 8 release notes: https://wiki.lyrasis.org/display/DSDOC8x/Release+Notes (các trang chi tiết bị chặn robots)
- Koha manual: https://koha-community.org/manual/latest/en/html/index.html
- FOLIO docs: https://docs.folio.org/docs/ ; ERM https://docs.folio.org/docs/erm/
- KBART https://niso.org/standards-committees/kbart ; SUSHI https://www.niso.org/workrooms/sushi ; COUNTER R5 https://www.projectcounter.org/code-of-practice-5-0-sections/3-0-technical-specifications/
- Luật Thư viện 46/2019/QH14 (bản hợp nhất 39/VBHN-VPQH 2026): https://thuvienphapluat.vn/van-ban/van-hoa-xa-hoi/van-ban-hop-nhat-39-vbhn-vpqh-2026-luat-thu-vien-699507.aspx
- TT 14/2023/TT-BGDĐT (tiêu chuẩn thư viện đại học, nguồn thứ cấp): https://hoatieu.vn/phap-luat/thong-tu-14-2023-tt-bgddt-221961
- TT 53/2026/TT-BGDĐT (sau đại học, thay TT 23/2021 và 18/2021): https://luatvietnam.vn/giao-duc/thong-tu-53-2026-tt-bgddt-quy-che-tuyen-sinh-va-dao-tao-sau-dai-hoc-moi-nhat-440236-d1.html
- Luật BVDLCN 91/2025, NĐ 356/2025; Luật An ninh mạng 116/2025; Luật SHTT 131/2025: lấy lại từ docs/05-bao-mat.md, chưa tự kiểm.

Giới hạn nguồn: Koha, RDA, BIBFRAME, Z39.50, NCIP, SIP2, OpenURL, EZproxy, SWORD, IIIF, PREMIS, ORCID dùng hiểu biết chung, không có trang xác nhận trong phiên. Hiệu lực NĐ 93/2020 và NĐ 85/2016 chưa xác minh được.

Đính chính văn bản: TT 14/2022 là về kiểm định viên, tiêu chuẩn thư viện đại học là TT 14/2023. Không tìm thấy TT 20/2014 về nộp lưu luận văn. Docs/05 ghi "NĐ 331/2026" còn nguồn tìm được là NĐ 333/2026, cần đối chiếu.

## Bảng đối chiếu chức năng

### 1. Repository (mốc DSpace)

| Chức năng | Mức | Ghi chú / bằng chứng |
|---|---|---|
| Item, nhiều tệp, role original/reading/ocr/thumbnail | ĐỦ | schema/30-repository.sql |
| Workflow nộp, duyệt, trả lại, công bố; thoả thuận giấy phép | ĐỦ | `submission.state`, CHECK `licence_agreed_at` |
| Quét virus, kiểm PDF | ĐỦ | repository/virus-scanner.ts |
| Quyền truy cập theo tệp, embargo, ẩn/withdraw có tombstone | ĐỦ | access/decide.ts, OAI báo deleted |
| Handle cấp khi công bố | MỘT PHẦN | chỉ cấp số, chờ tiền tố thật; không resolve handle.net |
| Collections phân cấp | MỘT PHẦN | có `parent_id`, nhưng web không có trang duyệt theo bộ sưu tập |
| Metadata DC | MỘT PHẦN | ~12 trường cố định, không registry tuỳ biến, không `dc.rights`, `dcterms.*` |
| Hiển thị giấy phép CC / dc.rights | MỘT PHẦN | có licence trong DB, trang tài liệu không hiện |
| Authority tác giả/chủ đề | MỘT PHẦN | nhãn và liên kết; không see/see-also, không VIAF/LCSH |
| Item versioning (nộp phiên bản mới) | MỘT PHẦN | file.version có, chưa có giao diện |
| Facets | MỘT PHẦN | loại, năm, ngôn ngữ, khoa; thiếu tác giả, chủ đề, collection |
| Browse theo tác giả, nhan đề, ngày, chủ đề, collection | THIẾU | web chỉ có tim-kiem, tai-lieu, doc |
| sitemap.xml, robots.txt, RSS/Atom | THIẾU | grep không thấy |
| Highwire cho Google Scholar | MỘT PHẦN | có title, author, date; thiếu `citation_pdf_url`, `citation_doi`, abstract URL |
| OAI-PMH 2.0 (6 verb, token, deleted, set) | ĐỦ | integration/oai.controller.ts; chưa kiểm XSD |
| OAI ngoài oai_dc (openaire, rioxx, mods, mets), COAR Access Rights/Resource Types | THIẾU | `ListMetadataFormats` chỉ oai_dc |
| DOI cấp/đăng ký, ORCID, ROR | THIẾU | chỉ lưu DOI nhập vào |
| SWORD, IIIF, RDF/linked data | THIẾU | chỉ có JSON-LD schema.org trên trang |
| Import/export SAF, sửa metadata hàng loạt | THIẾU | chỉ có CLI ingest từng tài liệu |
| Request-a-copy tệp hạn chế | THIẾU | |
| Đếm lượt tải, lọc bot | THIẾU | chỉ đếm phiên đọc online |
| COUNTER IR (TSV) | MỘT PHẦN | không SUSHI, không TR/DR/PR |
| Fixity check định kỳ | THIẾU | cột `fixity_checked_at` có nhưng không mã nào ghi |
| PDF/A, OAIS/PREMIS/METS, curation tasks | THIẾU | |
| Xem toàn văn khi duyệt, email báo trạng thái luận văn | THIẾU | tự ghi nhận chưa làm |
| Giao diện tiếng Anh | THIẾU | `/vi/` và `lang="vi"` gắn cứng |
| Bảo vệ nội dung, trình đọc | ĐỦ (vượt DSpace) | media-gateway, ảnh trang mã hoá |

### 2. Quản trị thư viện (mốc Koha, FOLIO)

| Chức năng | Mức | Ghi chú |
|---|---|---|
| Biên mục, item/bản in, lịch sử sửa, trùng lặp | ĐỦ | catalog/cataloging.service.ts |
| Nhập/xuất MARC, CSV/XLSX, hoàn tác nhập | ĐỦ | |
| Copy cataloguing SRU | MỘT PHẦN | tra theo ISBN, chưa thử máy chủ thật; không có Z39.50 |
| Máy chủ Z39.50/SRU | THIẾU | |
| Số gọi, DDC/Cutter, RDA, BIBFRAME | THIẾU/MỘT PHẦN | `call_number` text tự do |
| Mượn, trả, gia hạn, luật mượn, lịch đóng cửa | ĐỦ | circulation/desk.ts, rules.ts |
| Đặt trước, phạt, miễn phạt, thu phí VietQR | ĐỦ | chưa thử ngân hàng thật |
| Điều chuyển giữa cơ sở | ĐỦ | chưa in phiếu kèm |
| Tự mượn/kiosk, kiểm kê, mất mạng | ĐỦ/MỘT PHẦN | mất mạng chỉ mượn trả |
| Course reserves | ĐỦ | course/reserves.ts |
| Import bạn đọc từ SIS | ĐỦ | chưa thử tệp thật |
| Serials (đăng ký, dự báo số, nhận từng số) | THIẾU | lỗ hổng lớn |
| Bổ sung: đề nghị, duyệt, đặt, nhận, ngân sách | MỘT PHẦN | thiếu nhà cung cấp, hoá đơn, nhiều quỹ; bạn đọc/giảng viên chưa đề nghị mua được |
| Liên thư viện ILL, NCIP | THIẾU | |
| In nhãn gáy, mã vạch, thẻ bạn đọc | THIẾU | cần xác nhận thêm |
| ERM: hợp đồng, ngày hết hạn | MỘT PHẦN | thiếu licence terms, KBART, eHoldings, nhắc hết hạn |
| EZproxy/proxy truy cập CSDL ngoài, Shibboleth/SAML | THIẾU | người dùng ngoài khuôn viên chưa vào được CSDL mua |
| OPAC: duyệt kệ, tag, đánh giá | THIẾU | |
| Thông báo | MỘT PHẦN | 5 mẫu; thiếu thư báo phạt, hết hạn thẻ, huỷ đặt trước |
| Báo cáo tuỳ biến, xuất bảng | MỘT PHẦN | chỉ báo cáo cố định |
| Kiểm soát nhất quán (gộp tác giả/đề mục, hoàn tác) | THIẾU | docs/02 hứa nhưng docs/12 không liệt kê là còn nợ |
| Tạo/tạm dừng trường (quản trị hệ thống) | THIẾU | `unilib_platform` chưa có mã ứng dụng |

### 3. Pháp lý Việt Nam

| Yêu cầu | Mức | Ghi chú |
|---|---|---|
| Nộp, duyệt, công bố luận văn (Luật TV Điều 9, 14) | MỘT PHẦN | thiếu kiểm đạo văn, duyệt theo khoa |
| Đăng toàn văn ≥30 ngày trước cấp bằng, đề tài mật (TT 53/2026) | THIẾU | chưa có cờ mật hay bộ đếm; chi tiết nộp lưu chưa đọc được toàn văn |
| Gửi dữ liệu cho Thư viện Quốc gia | THIẾU | |
| Biên mục MARC 21 | ĐỦ | |
| Báo cáo theo TT 14/2023, báo cáo năm (Luật TV Điều 39.7) | MỘT PHẦN | ngưỡng là giả định; thiếu chỗ ngồi, diện tích, % số hoá nội sinh |
| Sao lưu có khôi phục, tương thích định dạng (Điều 27, 31) | MỘT PHẦN | sao lưu một trường có diễn tập; chưa pgBackRest, SeaweedFS, OpenSearch thật |
| Dữ liệu cá nhân: xem, xuất, xoá, rút đồng ý, báo vi phạm | THIẾU | chỉ xuất/xoá cả trường; có anonymize lịch sử mượn; trang "Dữ liệu của tôi" mới là thiết kế |
| Ngoại lệ Điều 25 Luật SHTT | CHƯA THẤY | |
| ATTT cấp độ | MỘT PHẦN | thiếu hồ sơ cấp độ |

## Liên thông LMS và DSpace

LMS dùng: REST `/api`, `discover/search/objects` (+ `f.has_content_in_original_bundle`), `core/items/{id}?embed=bundles/bitstreams`, `authz ... canDownload` (dự phòng Range 0-0), OAI `ListRecords` oai_dc theo set và `from`, well-known `/.well-known/unilib`, webhook CloudEvents ký HMAC, nhập gói zip từ bitstream.

UniLib đáp ứng đủ từng điểm LMS đọc (kiểm bằng đọc code). Chưa chạy ghép thật qua HTTPS. Hai rủi ro cần thử: (1) tải trọn tệp `.zip` qua route bitstream, route `/v1/content` đòi Range và trả 416 nếu thiếu, cần xác nhận route `/server/api/core/bitstreams/:id/content` có khác không; (2) mỗi bitstream một lần `canDownload`, nếu bật rate limit thì phải cấp hạn mức cho IP LMS (chưa có IP).

Với client DSpace khác ngoài LMS, UniLib chưa có: communities, collections, bundles, bitstreamformats, metadatafields, handles, authn, submission, SWORD, facets chuẩn. Mô hình lệch: không có Community/Collection nhưng OAI set `col_<uuid>` và `scope` nhận collection.

## Sẵn sàng tích hợp và các góc kỹ thuật khác

Đạt (đọc code): OIDC kiểm aud/azp/amr, back-channel logout; webhook ký, xoay khoá, retry, replay; SSRF guard; RLS đủ bảng, hàm SECURITY DEFINER đặt search_path, audit append-only, @Access bắt buộc; migration expand/contract có checksum; khôi phục một trường có diễn tập; kho nội dung mã hoá; axe 48 trang.

Thiếu hoặc yếu:
- Không có OpenAPI. Lỗi không theo RFC 9457. Không Idempotency-Key, ETag, Deprecation ngoài circulation. Phân trang không đồng nhất.
- Không có rate limit toàn API: `requests_per_s` có trong DB nhưng không mã nào dùng.
- Máy-máy chỉ 2 scope (`clearance:read`, `sip:session`).
- SIP2 chỉ 8 lệnh, thiếu 01, 37, 15, 25, 93, 97; idempotency trong RAM; chưa thử thiết bị.
- COUNTER: chưa SUSHI, chưa TR/DR/PR.
- SIS: chỉ FolderFeed CSV, chưa có ApiFeed.
- Không có gói cài đặt: không Dockerfile cho api, worker, web, admin, gateway, sip-bridge; compose chỉ để dev; không lệnh tạo trường (seed SQL rời), không lệnh tạo `tenant_admin` đầu tiên (vòng chờ nhau với cấu hình OIDC).
- README thiếu nhiều biến môi trường (`OFFLINE_*`, `READ_BURST_PAGES`, `RENDER_MAX_PAGES`, `FILE_PROCESSOR_*`, `VALKEY_URL`...), thiếu dòng tạo `content-cache-1.key` và KEK; nhiều mặc định rơi về 127.0.0.1 khi thiếu biến.
- `/healthz` chỉ trả ok, không readiness, không `/metrics`, log không thống nhất, worker không heartbeat.
- Xoay secret chỉ có KEK; thiếu hướng dẫn cho MEDIA_GATEWAY_KEY, khoá S3, oidc-web, smtp, mật khẩu DB.
- Header bảo mật: API không helmet/HSTS; CSP web/admin bản tối thiểu; `audit_log.ip` không bao giờ được ghi; audit chưa ghi đăng nhập thất bại và truy cập bị chặn; không có màn hình xem audit chung; chưa TLS tới CSDL.
- Test: bài `ops/` (khôi phục, migrate, pgbouncer) không nằm trong `pnpm kiem-tra`; không test nâng cấp baseline lên migration; chỉ Chromium; không đo coverage; web gần như không test đơn vị; module mỏng: eresource, tenant-admin, inventory, acquisition, brand, settings; k6 và a11y không chạy mặc định.
- Giao diện: không `error.tsx`/`loading.tsx`; không chế độ tối; i18n chưa có; hàng chờ luận văn cắt 200 dòng; email trạng thái luận văn chưa nối.
- Phụ thuộc: chưa chạy `pnpm audit`, chưa quét bí mật trong CI.

## Cần thiết bị, tài khoản, quyết định nhà trường

WSO2 thật (tên amr, claim mã sinh viên), SIS API và CSV thật, VNPay/SePay/sao kê, SMTP, thiết bị SIP2/RFID, mô hình AI thật, LMS thật qua HTTPS và IP LMS, Safari/Firefox/iPhone cho đọc offline, nền chạy production (VM hay K8s), TLS/WAF/DNS, kho sao lưu ngoài, kiểm thử xâm nhập, tiền tố Handle thật, chính sách mượn, hồ sơ cấp độ ATTT, pháp chế dữ liệu cá nhân, đối chiếu văn bản (NĐ 93/2020, NĐ 85/2016, toàn văn TT 53/2026 phần nộp lưu).

## Đề xuất gom việc (ít đợt, ít conflict)

Mỗi đợt một nhánh từ `develop`, tính năng mới là tệp mới, đặc tả ở `docs/dac-ta/<tên>.md`. Đổi schema phải kèm migration.

1. Đợt A, Repository chuẩn (module catalog, discovery, integration, web): browse theo tác giả/nhan đề/ngày/chủ đề/collection, facets thêm, sitemap, robots, RSS, citation_pdf_url và citation_doi, hiển thị giấy phép, OAI thêm `oai_openaire` và COAR, kiểm XSD, request-a-copy.
2. Đợt B, Bảo quản và thống kê: job fixity, đếm lượt tải và lọc bot, COUNTER TR/IR và SUSHI, export/import SAF, sửa metadata hàng loạt.
3. Đợt C, Nền cài đặt: Dockerfile các app, compose production mẫu, lệnh tạo trường và `tenant_admin` đầu tiên, `/readyz`, `/metrics`, log JSON, bảng biến môi trường sinh từ code, runbook xoay secret, đưa test `ops/` vào `kiem-tra`.
4. Đợt D, API công khai: OpenAPI, RFC 9457, rate limit theo `requests_per_s`, scope token máy, SIP2 thêm lệnh, header bảo mật, ghi ip và mở rộng audit.
5. Đợt E, Pháp lý: "Dữ liệu của tôi" (xuất, ẩn danh, rút đồng ý), cờ đề tài mật và bộ đếm 30 ngày, báo cáo theo TT 14/2023, đầu ra cho Thư viện Quốc gia (sau khi đọc toàn văn).
6. Đợt F, ILS còn thiếu (làm sau khi người dùng chọn): serials, bổ sung đủ chu trình và đề nghị mua của bạn đọc, ILL, in nhãn, authority thật, ERM và EZproxy, i18n vi/en, error boundary.

Đợt A, B, D chạm module khác nhau nên chạy song song được. Đợt C chủ yếu ngoài `apps/api/src/modules`. Đợt E đụng repository và accounts, nên chạy sau A.
