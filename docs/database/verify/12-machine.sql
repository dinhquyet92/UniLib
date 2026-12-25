-- Token máy (docs/dac-ta/sis.md)
INSERT INTO iam.machine_client (id, client_id, name, scopes) VALUES
  ('12000000-0000-0000-0000-000000000001', 'phan-mem-dao-tao', 'Quản lý đào tạo', '{clearance:read}');
SELECT pg_temp.must_fail('Mỗi client id chỉ khai một lần trong một trường',
  $q$ INSERT INTO iam.machine_client (client_id, name, scopes) VALUES ('phan-mem-dao-tao', 'x', '{sip:session}') $q$, '23505');
SELECT pg_temp.must_fail('Máy phải có ít nhất một scope',
  $q$ INSERT INTO iam.machine_client (client_id, name, scopes) VALUES ('may-2', 'x', '{}') $q$, '23514');
SET LOCAL app.tenant_id = '0000000b-0000-0000-0000-000000000000';
SELECT pg_temp.must_be('Máy khai ở trường 1 không phải là máy của trường 2',
  NOT EXISTS (SELECT FROM iam.machine_client WHERE client_id = 'phan-mem-dao-tao'));
SELECT pg_temp.must_fail('Máy của trường 2 không gắn được vào cơ sở của trường 1',
  $q$ INSERT INTO iam.machine_client (client_id, name, scopes, library_id)
      VALUES ('tram-1', 'x', '{sip:session}', '00000000-0000-0000-0000-0000000000a1') $q$, '23503');
