// WARNING: publishing this integration under another version number, even a
//          minor or patch one, creates a new signing secret. The container
//          answers 401 to every request for the new version until that
//          secret is added to BP_SIGNING_SECRETS.
export const apiVersion = '1.0.0' // do not bump: tied to a single deployment (EKS via DAB) and its integration version
