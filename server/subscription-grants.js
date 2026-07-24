const ensureSubscriptionGrants = (user) => {
  user.subscriptionGrants = Array.isArray(user.subscriptionGrants) ? user.subscriptionGrants : [];
  return user.subscriptionGrants;
};

const hasSubscriptionGrant = (user, templateId, squadId) => (
  Array.isArray(user?.subscriptionGrants)
  && user.subscriptionGrants.some((grant) => grant.templateId === templateId && grant.squadId === squadId)
);

const addSubscriptionGrants = (user, templateIds, squadId, allowedTemplateIds, now = Date.now()) => {
  const acceptedTemplateIds = Array.isArray(templateIds)
    ? templateIds.filter((templateId) => allowedTemplateIds.has(templateId))
    : [];
  const grants = ensureSubscriptionGrants(user);
  acceptedTemplateIds.forEach((templateId) => {
    grants.push({ templateId, squadId, grantedAt: now });
  });
  return acceptedTemplateIds.length;
};

const consumeSubscriptionGrant = (user, templateId, squadId) => {
  if (!Array.isArray(user?.subscriptionGrants)) return false;
  const grantIndex = user.subscriptionGrants.findIndex((grant) => (
    grant.templateId === templateId && grant.squadId === squadId
  ));
  if (grantIndex < 0) return false;
  user.subscriptionGrants.splice(grantIndex, 1);
  return true;
};

module.exports = {
  addSubscriptionGrants,
  consumeSubscriptionGrant,
  hasSubscriptionGrant
};
