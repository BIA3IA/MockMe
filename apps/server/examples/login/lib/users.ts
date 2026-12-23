export function findByEmail<User extends { email: string }>(users: User[], email: string) {
  return users.find((user) => user.email === email.toLowerCase());
}
