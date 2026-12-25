# Bộ xử lý tệp cách ly (docs/16-ocr-toan-van.md): làm sạch, OCR PDF và vẽ lại ảnh nhận diện. Worker chạy mỗi tệp trong một container dùng
# một lần: không mạng, không root, hệ tệp chỉ đọc, có trần CPU, RAM, thời gian. Ảnh này không tự
# bảo đảm các điều đó; xem lệnh chạy trong apps/api/src/modules/repository/file-processor.ts.
FROM ubuntu:24.04

# Tesseract 5 (Apache-2.0). Gói apt chỉ có mô hình "fast"; tiếng Việt và tiếng Anh thay bằng
# "best" cùng giấy phép, chính xác hơn rõ với chữ có dấu. Ghim bản phát hành 4.1.0 bằng SHA-256.
RUN apt-get update \
 && apt-get install -y --no-install-recommends tesseract-ocr python3 python3-venv librsvg2-bin \
 && rm -rf /var/lib/apt/lists/*
ADD --checksum=sha256:b6b49293d95d0b6dbd8780174627e82c75be957b6f4ed9862155540d6b00bb45 \
    https://raw.githubusercontent.com/tesseract-ocr/tessdata_best/4.1.0/vie.traineddata /usr/share/tesseract-ocr/5/tessdata/vie.traineddata
ADD --checksum=sha256:8280aed0782fe27257a68ea10fe7ef324ca0f8d85bd2fd145d1c2b560bcb66ba \
    https://raw.githubusercontent.com/tesseract-ocr/tessdata_best/4.1.0/eng.traineddata /usr/share/tesseract-ocr/5/tessdata/eng.traineddata
RUN chmod 644 /usr/share/tesseract-ocr/5/tessdata/*.traineddata

# Không dùng Ghostscript (AGPL): OCRmyPDF 17 vẽ trang bằng pypdfium2 và xuất PDF thường.
# Máy dựng ảnh nằm sau proxy có chứng chỉ riêng: truyền HTTPS_PROXY bằng --build-arg và chứng chỉ
# bằng --secret id=ca,src=<tệp>. Không có thì bỏ qua; cả hai đều không nằm lại trong ảnh.
COPY requirements.txt /opt/unilib/requirements.txt
RUN --mount=type=secret,id=ca,required=false \
    python3 -m venv /opt/venv \
 && if [ -f /run/secrets/ca ]; then export PIP_CERT=/run/secrets/ca; fi \
 && /opt/venv/bin/pip install --no-cache-dir --no-deps -r /opt/unilib/requirements.txt \
 && /opt/venv/bin/pip check
COPY processor.py /opt/unilib/processor.py

ENV PATH=/opt/venv/bin:$PATH OMP_THREAD_LIMIT=1 PYTHONDONTWRITEBYTECODE=1 HOME=/tmp TMPDIR=/tmp
USER 65534:65534
WORKDIR /tmp
ENTRYPOINT ["python3", "-I", "/opt/unilib/processor.py"]
