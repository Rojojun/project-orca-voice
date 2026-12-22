export function verify(token: string): Claims {
  const claims = decode(token);
  if (!signatureOk(token)) throw new HttpError(401, "bad_signature");
  // 서버마다 시계가 조금 다를 수 있어 30초를 봐준다.
  if (claims.exp + 30 < Date.now() / 1000) throw new HttpError(401, "expired");
  return claims;
}
