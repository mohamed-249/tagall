'use strict';
function createAdminService(db) {
  return {
    isAdmin: id => db.isAdmin(id),
    add: id => db.addAdmin(id),
    remove: id => db.removeAdmin(id),
    list: () => db.listAdmins()
  };
}
module.exports = { createAdminService };
