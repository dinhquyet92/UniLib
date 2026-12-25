-- Cơ sở dữ liệu mua
INSERT INTO eresource.resource (id, name) VALUES ('47000000-0000-0000-0000-000000000001', 'CSDL thử');
INSERT INTO eresource.subscription (resource_id, starts_on, ends_on, cost)
  VALUES ('47000000-0000-0000-0000-000000000001', '2026-01-01', '2026-12-31', 1000);
SELECT pg_temp.must_fail('Ngày kết thúc không trước ngày bắt đầu',
  $q$ INSERT INTO eresource.subscription (resource_id, starts_on, ends_on, cost)
      VALUES ('47000000-0000-0000-0000-000000000001', '2026-02-01', '2026-01-01', 1) $q$, '23514');
INSERT INTO eresource.usage VALUES (DEFAULT, '47000000-0000-0000-0000-000000000001', 'TR_J1', '2026-01-01', 'Total_Item_Requests', 5);
SELECT pg_temp.must_fail('Một số đo chỉ có một dòng cho mỗi báo cáo và tháng',
  $q$ INSERT INTO eresource.usage VALUES (DEFAULT, '47000000-0000-0000-0000-000000000001', 'TR_J1', '2026-01-01', 'Total_Item_Requests', 7) $q$, '23505');
SELECT pg_temp.must_fail('Tháng của số liệu là ngày đầu tháng',
  $q$ INSERT INTO eresource.usage VALUES (DEFAULT, '47000000-0000-0000-0000-000000000001', 'PR', '2026-01-02', 'Total_Item_Requests', 1) $q$, '23514');
