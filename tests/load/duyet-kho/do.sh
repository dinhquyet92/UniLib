#!/bin/bash
# Đo các địa chỉ duyệt kho trên API đang chạy ở cổng 3991 với CSDL a2_tai (xem nap.mjs). Mỗi dòng: 5 lần gọi, giây tổng cộng.
# đo: tên | đường dẫn ; 5 lần, in thời gian từng lần (giây)
t() { name="$1"; path="$2"; out=""; for i in 1 2 3 4 5; do s=$(curl -s -o /dev/null -w '%{time_total} %{http_code} %{size_download}' -H 'host: tai.a2.example' "http://127.0.0.1:3991$path"); out="$out $s |"; done; echo "$name: $out"; }
t years /v1/browse/years
t authors-all /v1/browse/authors
t authors-from-n /v1/browse/authors?from=n
t authors-khac /v1/browse/authors?from=khac
t subjects /v1/browse/subjects
t titles-all /v1/browse/titles
t titles-from-g /v1/browse/titles?from=g
t dates-all /v1/browse/dates
t dates-2020 '/v1/browse/dates?year=2020'
t collections /v1/collections
ID=$(curl -s -H 'host: tai.a2.example' http://127.0.0.1:3991/v1/collections | python3 -c "import json,sys; d=json.load(sys.stdin)['items']; print([n for n in d if n['code']=='g1'][0]['id'])")
t collection-root "/v1/collections/$ID"
AK=$(curl -s -H 'host: tai.a2.example' 'http://127.0.0.1:3991/v1/browse/authors?from=n&limit=1' | python3 -c "import json,sys; print(json.load(sys.stdin)['items'][0]['key'])")
t author-items "/v1/browse/authors/$AK/items"
SID=$(curl -s -H 'host: tai.a2.example' http://127.0.0.1:3991/v1/browse/subjects | python3 -c "import json,sys; print(json.load(sys.stdin)['items'][0]['authorityId'])")
t subject-items "/v1/browse/subjects/$SID/items"
