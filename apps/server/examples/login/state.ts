import { defineState } from "mockme";

export default defineState({
  users: [{ id: "1", email: "ada@example.com", password: "secret", name: "Ada" }],
  logins: 0,
});
