// Ранги ролей (одни и те же для пользователей и для участников чатов)
export const ROLE_RANK = { user: 0, 'low-admin': 1, 'med-admin': 2, 'high-admin': 3, owner: 4 };

export const rank = (role) => ROLE_RANK[role] ?? -1;

export const isAdmin = (role) => rank(role) >= 1;

// Менять права можно только тем, кто ниже тебя по рангу, и выдавать можно только роли ниже своей.
// Так админ не сможет ни повысить сам себя, ни тронуть равного или старшего.
export const canManage = (actorRole, targetRole, newRole) =>
  rank(actorRole) > rank(targetRole) && (newRole === undefined || rank(actorRole) > rank(newRole));
