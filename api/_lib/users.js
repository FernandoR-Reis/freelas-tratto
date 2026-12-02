export function cleanName(value, max = 120) {
  return typeof value === 'string' ? value.replace(/[\r\n<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

export async function listAuthUsers(admin) {
  const users = [];
  for (let page = 1; page <= 10; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    users.push(...data.users);
    if (data.users.length < 200) break;
  }
  return users;
}

export async function findUserByEmail(admin, email) {
  return (await listAuthUsers(admin)).find(u => (u.email || '').toLowerCase() === email) || null;
}
