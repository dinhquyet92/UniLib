-- Cấu hình đăng nhập lần đầu của trường mới (docs/dac-ta/cai-dat-van-hanh.md mục 5): hàm hẹp cho unilib_worker, giải vòng chờ OIDC.

-- Cấu hình đăng nhập LẦN ĐẦU của một trường mới (lệnh unilib-admin, docs/dac-ta/cai-dat-van-hanh.md mục 3.5). Quản trị trường chỉ
-- đăng nhập được khi dòng 'oidc' đã có, mà set_login_config chỉ sửa dòng đã có và không tài khoản nào ngoài superuser ghi được
-- tenancy.integration: hàm này giải vòng chờ đó. Hẹp có chủ đích: chỉ cho trường của giao dịch đang đặt, chỉ khi trường còn
-- 'provisioning' (chưa mở cho ai) và chưa có dòng 'oidc'; cùng danh sách khoá và luật "phải có bước hai" như set_login_config.
-- Chỉ unilib_worker gọi được; API và unilib_platform thì không.
CREATE FUNCTION tenancy.seed_login_config(p_config jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE k text;
BEGIN
  IF tenancy.current_tenant() IS NULL THEN RAISE EXCEPTION 'tenant not set' USING ERRCODE = 'P0001'; END IF;
  IF jsonb_typeof(p_config) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'login config must be an object' USING ERRCODE = '22023'; END IF;
  FOR k IN SELECT jsonb_object_keys(p_config) LOOP
    IF k NOT IN ('issuer','web_client_id','admin_client_id','code_claim','scope','second_factors') THEN
      RAISE EXCEPTION 'unknown login config key %', k USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF NOT (p_config ? 'issuer' AND p_config ? 'web_client_id' AND p_config ? 'code_claim')
     OR (p_config ? 'admin_client_id' AND jsonb_array_length(coalesce(p_config->'second_factors', '[]')) = 0) THEN
    RAISE EXCEPTION 'login config incomplete' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT FROM tenancy.tenant WHERE id = tenancy.current_tenant() AND status = 'provisioning') THEN
    RAISE EXCEPTION 'tenant is not provisioning' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES (tenancy.current_tenant(), 'oidc', p_config)
    ON CONFLICT (tenant_id, kind) DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION 'login config already exists' USING ERRCODE = 'P0001'; END IF;
END $$;

REVOKE EXECUTE ON FUNCTION tenancy.seed_login_config(jsonb) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION tenancy.seed_login_config(jsonb) TO unilib_worker;
