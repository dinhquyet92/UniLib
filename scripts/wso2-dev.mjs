#!/usr/bin/env node
// Cấu hình một WSO2 Identity Server 7.1 TRỐNG trên máy phát triển cho UniLib:
//   docker run -d --name wso2 -p 127.0.0.1:9443:9443 wso2/wso2is:7.1.0
//   NODE_TLS_REJECT_UNAUTHORIZED=0 node scripts/wso2-dev.mjs http://lib.truong1.localhost:3000
// Chứng chỉ có sẵn trong ảnh Docker 7.1.0 đã hết hạn; cổng web chỉ gọi được WSO2 sau khi
// thay bằng chứng chỉ mới và trỏ NODE_EXTRA_CA_CERTS vào đó.
// Đây cũng là bản ghi chính xác những gì người quản trị WSO2 của trường cần bật.
// In ra JSON gồm client id, secret và tài khoản thử. Không chạy trên máy chủ thật.
const base = process.env.WSO2_URL ?? 'https://localhost:9443';
const origin = process.argv[2];
if (!origin || !['localhost', '127.0.0.1'].includes(new URL(base).hostname)) {
  console.error('Cách dùng: node scripts/wso2-dev.mjs <địa chỉ cổng web>; chỉ chạy với WSO2 ở localhost');
  process.exit(2);
}
const auth = `Basic ${Buffer.from('admin:admin').toString('base64')}`;

async function call(method, path, body, okay = []) {
  const response = await fetch(base + path, {
    method,
    headers: { authorization: auth, 'content-type': 'application/json', accept: 'application/json' },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok && !okay.includes(response.status)) throw new Error(`${method} ${path}: ${response.status} ${text}`);
  return { location: response.headers.get('location'), data: text ? JSON.parse(text) : null };
}

// Mã sinh viên/cán bộ nằm ở thuộc tính employeeNumber, đưa ra ngoài thành claim student_code.
const oidcDialect = Buffer.from('http://wso2.org/oidc/claim').toString('base64url');
await call('POST', `/api/server/v1/claim-dialects/${oidcDialect}/claims`,
  { claimURI: 'student_code', mappedLocalClaimURI: 'http://wso2.org/claims/extendedExternalId' }, [409]);
await call('POST', '/api/server/v1/oidc/scopes',
  { name: 'unilib', displayName: 'UniLib', description: 'Mã sinh viên, cán bộ', claims: ['student_code'] }, [409]);

const claim = (name) => ({ claim: { uri: `http://wso2.org/claims/${name}` }, mandatory: false });
async function createApp(name, appOrigin) {
  // WSO2 chỉ nhận nhiều địa chỉ qua regexp; dấu chấm phải thoát để không khớp tên miền khác.
  const exact = appOrigin.replaceAll('.', '\\.');
  const { location } = await call('POST', '/api/server/v1/applications', {
    name,
    advancedConfigurations: { skipLoginConsent: true, skipLogoutConsent: true },
    claimConfiguration: {
      dialect: 'LOCAL',
      requestedClaims: ['extendedExternalId', 'fullname', 'emailaddress'].map(claim),
      subject: { claim: { uri: 'http://wso2.org/claims/userid' } },
    },
    inboundProtocolConfiguration: {
      oidc: {
        grantTypes: ['authorization_code', 'refresh_token'],
        callbackURLs: [`regexp=(${exact}/api/auth/callback|${exact}/)`],
        publicClient: false,
        pkce: { mandatory: true, supportPlainTransformAlgorithm: false },
        accessToken: { type: 'JWT', userAccessTokenExpiryInSeconds: 300, applicationAccessTokenExpiryInSeconds: 300,
          bindingType: 'sso-session', revokeTokensWhenIDPSessionTerminated: true, validateTokenBinding: false },
        refreshToken: { expiryInSeconds: 43200, renewRefreshToken: true },
        idToken: { expiryInSeconds: 300, audience: [] },
        logout: { backChannelLogoutUrl: process.env.BACKCHANNEL_URL ?? `${appOrigin}/api/auth/backchannel-logout` },
      },
    },
  });
  const id = location.split('/').pop();
  const { data } = await call('GET', `/api/server/v1/applications/${id}/inbound-protocols/oidc`);
  return { id, clientId: data.clientId, clientSecret: data.clientSecret };
}

const enterprise = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
async function createUser(userName, code, givenName) {
  const { data } = await call('POST', '/scim2/Users', {
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:User', enterprise],
    userName, password: 'Unilib-dev-1!', name: { givenName, familyName: 'Nguyễn' },
    emails: [{ value: `${userName}@example.com`, primary: true }],
    ...(code && { [enterprise]: { employeeNumber: code } }),
  });
  return { id: data.id, userName, password: 'Unilib-dev-1!', code };
}

const suffix = process.env.SUFFIX ?? '';
console.log(JSON.stringify({
  issuer: `${base}/oauth2/token`,
  web: await createApp(`unilib-web${suffix}`, origin),
  users: [await createUser(`minhanh${suffix}`, `SV-000123${suffix}`, 'Minh Anh'), await createUser(`khach${suffix}`, null, 'Khách')],
}, null, 2));
