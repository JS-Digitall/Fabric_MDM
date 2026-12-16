// Entry point: each module registers its MDM Functions on import.
// Contract: packages/shared/src/mdm.ts (MdmFunctionsSchema). Every Function takes one `input` parameter.
import './mdm/catalog-functions.js';
import './mdm/member-functions.js';
import './mdm/security-functions.js';
import './mdm/change-request-functions.js';
import './mdm/import-functions.js';
import './mdm/duplicate-functions.js';
import './mdm/rule-functions.js';
import './mdm/hierarchy-functions.js';
import './mdm/lock-functions.js';
import './mdm/publication-functions.js';
import './mdm/retention-functions.js';
import './mdm/jobs-functions.js';
import './mdm/notify-functions.js';
import './mdm/alerts-functions.js';
