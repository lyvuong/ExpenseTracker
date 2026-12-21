# CLAUDE.md

## Shared Taxonomy (with Statements)
* `src/constants/categories.ts` and `src/utils/taxGuidance.ts` are mirrored in `../Statements/src/utils/categoryTaxonomy.ts`.
* When adding or changing a category/subcategory or tax guidance, update BOTH repos and deploy BOTH apps (ExpenseTracker and Statements). See `docs/TAXONOMY_SUPERSET.md` for known differences.

## Shared Accounts (Statements owns, ExpenseTracker reads)
* `households/{code}/accounts` is written by Statements and only subscribed to by ExpenseTracker. Changing the account doc shape, `accountCategory` values, path or security rules means updating BOTH repos and deploying BOTH apps. See `docs/SHARED_ACCOUNTS_CONTRACT.md`.
