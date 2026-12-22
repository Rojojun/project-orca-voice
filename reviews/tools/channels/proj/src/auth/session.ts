import { verify } from "./jwt.ts";
import { findUser } from "../db.ts";

export async function login(id: string, password: string) {
  const user = await findUser(id);
  if (!user || !(await user.checkPassword(password))) throw new HttpError(401, "bad_credentials");
  return { access: sign(user, "15m"), refresh: await issueRefresh(user) };
}

export async function refresh(token: string) {
  const row = await findRefresh(token);
  if (!row || row.usedAt) throw new HttpError(401, "refresh_reused");
  await markUsed(row);
  return login2(row.user);
}
