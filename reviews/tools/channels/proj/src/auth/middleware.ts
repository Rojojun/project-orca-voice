import { verify } from "./jwt.ts";
export async function requireLogin(req, res, next) {
  const token = req.headers.authorization?.replace("Bearer ", "");
  if (!token) return res.status(401).json({ error: "no_token" });
  try { req.user = verify(token); next(); }
  catch (e) { res.status(401).json({ error: e.code }); } // expired면 클라이언트가 POST /auth/refresh를 부르고 다시 요청한다.
}
