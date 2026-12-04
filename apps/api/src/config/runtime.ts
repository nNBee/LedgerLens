import { isValidTaxIdentifier } from "../validation/tax-identity.js";
import type { CompanyIdentity } from "../validation/invoice-roles.js";

export type RuntimeEnvironment = Record<string, string | undefined>;

export function readRuntimeCompanyIdentity(environment: RuntimeEnvironment = process.env): CompanyIdentity {
  const companyName = environment.COMPANY_NAME?.trim();
  const taxId = environment.COMPANY_TAX_ID?.trim();
  if (!companyName || !taxId || !isValidTaxIdentifier(taxId)) {
    throw new Error("COMPANY_CONFIGURATION_INVALID");
  }
  return { companyName, taxId };
}
