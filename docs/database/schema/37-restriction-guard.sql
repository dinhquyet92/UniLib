-- CSDL tự giữ hạn chế công bố (docs/dac-ta/phap-ly-vn.md, mục 3.6), kể cả với thao tác từ màn hình biên mục hay lệnh SQL chạy tay.
-- Cả hai chiều: đang hạn chế thì không mở được; còn đang mở thì không đặt được hạn chế (bên đặt phải đóng trước, cùng giao dịch).

-- Còn hạn chế thì chính sách đọc chỉ được là 'closed'. Khoá dòng biểu ghi để không lọt qua một hạn chế đang được đặt cùng lúc.
CREATE FUNCTION access.guard_restricted_policy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_instance uuid;
BEGIN
  SELECT i.id INTO v_instance
    FROM repository.digital_object o JOIN catalog.instance i ON (i.tenant_id, i.id) = (o.tenant_id, o.instance_id)
   WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.digital_object_id
     FOR NO KEY UPDATE OF i;
  IF EXISTS (SELECT FROM repository.restriction r
              WHERE r.tenant_id = NEW.tenant_id AND r.instance_id = v_instance AND r.state = 'active') THEN
    RAISE EXCEPTION 'instance % is restricted', v_instance USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_restricted_policy BEFORE INSERT OR UPDATE ON access.policy
  FOR EACH ROW WHEN (NEW.level <> 'closed') EXECUTE FUNCTION access.guard_restricted_policy();

-- Biểu ghi bị ẩn thì không công khai được.
CREATE FUNCTION repository.guard_hidden_instance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF repository.is_hidden(NEW.tenant_id, NEW.id) THEN
    RAISE EXCEPTION 'instance % is hidden', NEW.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_hidden_instance BEFORE INSERT OR UPDATE OF visibility ON catalog.instance
  FOR EACH ROW WHEN (NEW.visibility = 'public') EXECUTE FUNCTION repository.guard_hidden_instance();

CREATE FUNCTION repository.guard_restriction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.state IN ('declined','cancelled','lifted') THEN
    RAISE EXCEPTION 'restriction % is final', OLD.id USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.instance_id <> OLD.instance_id OR (OLD.state = 'active' AND NEW.state NOT IN ('active','lifted'))) THEN
    RAISE EXCEPTION 'restriction % can only be lifted', OLD.id USING ERRCODE = 'P0001';
  END IF;
  IF NEW.state = 'active' THEN
    PERFORM 1 FROM catalog.instance i WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.instance_id FOR NO KEY UPDATE;
    IF EXISTS (SELECT FROM access.policy p JOIN repository.digital_object o ON (o.tenant_id, o.id) = (p.tenant_id, p.digital_object_id)
                WHERE o.tenant_id = NEW.tenant_id AND o.instance_id = NEW.instance_id AND p.level <> 'closed')
       OR (NEW.kind = 'hidden' AND EXISTS (SELECT FROM catalog.instance i
                WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.instance_id AND i.visibility = 'public')) THEN
      RAISE EXCEPTION 'instance % is still open', NEW.instance_id USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_restriction BEFORE INSERT OR UPDATE ON repository.restriction
  FOR EACH ROW EXECUTE FUNCTION repository.guard_restriction();
-- Hạn chế không xoá, chỉ gỡ.
CREATE TRIGGER restriction_keep BEFORE DELETE ON repository.restriction
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();
