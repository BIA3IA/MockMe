import { uuid } from "mockme";
import { findByEmail } from "../../lib/users";
import { mock } from "./$types";

export default mock<{ email: string; password: string }>(({ body, state, reply }) => {
  const user = findByEmail(state.users, body.email);
  if (user?.password !== body.password) return reply(401, { error: "Wrong email or password" });
  state.logins++;
  return reply(200, { token: uuid(), user: { id: user.id, name: user.name } });
});
