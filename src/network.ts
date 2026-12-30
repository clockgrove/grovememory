import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";

// Give four addresses a share each of fetch's ten seconds to connect.
setDefaultAutoSelectFamilyAttemptTimeout(2500);
