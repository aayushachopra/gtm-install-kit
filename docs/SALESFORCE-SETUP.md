# Salesforce setup

A person does these steps once. They take about twenty minutes. Use a Developer Edition org or a sandbox first. `gtm verify` refuses to write to an ordinary org unless its owner clears that one org by id.

## What the kit does in Salesforce

- Reads one Account by its website, and that account's Contacts.
- Creates one Task on the account after a named person approves a draft. The task holds the email text for a person to send. Nothing is sent for you.
- It never updates or deletes a record. Account notes are not read in this version.

## 1. Get an org to test in

Sign up for a free Developer Edition org at developer.salesforce.com/signup, or use a sandbox of your own org.

## 2. Create the app the kit signs in with

1. Setup > App Manager > New External Client App.
2. Enable OAuth. Add the scope "Manage user data via APIs (api)". No other scope is needed.
3. Tick "Enable Client Credentials Flow".
4. After saving, open the app's policies and choose a "Run As" user. The kit can do what that user can do, so pick a user with as little access as the steps below need: read on Account and Contact, create on Task.
5. Copy the consumer key and the consumer secret.

Without the ticked flow and a Run As user, Salesforce answers the sign-in with `invalid_grant`.

## 3. Put three values in `.env`

```
SALESFORCE_DOMAIN=your-org.my.salesforce.com
SALESFORCE_CLIENT_ID=the consumer key
SALESFORCE_CLIENT_SECRET=the consumer secret
```

The domain is the host shown under Setup > My Domain. It ends in `.my.salesforce.com`. Do not use `login.salesforce.com`, and leave off `https://`. These values stay in `.env`. The kit never prints them and never hands them to a model.

## 4. Add the marker field

The kit writes each task once. If Salesforce does not answer, the kit looks for the task by a marker before anyone tries again. That needs one text field.

In Setup > Object Manager > Activity > Fields & Relationships, add a Text field of length 255 named Gtm_Marker, and give the Run As user's profile edit access.

Task fields are created on Activity. Salesforce gives the field the API name `Gtm_Marker__c`, which is the kit's default.

## 5. Add a do-not-contact checkbox

In Setup > Object Manager > Account > Fields & Relationships, add a Checkbox field, for example "Do Not Contact". Give the Run As user's profile read access to it, and to "Email Opt Out" on Contact.

## 6. Point the customer at Salesforce

In the customer's `customer.yaml`:

```yaml
crm:
  adapter: salesforce
  do_not_contact_field: Do_Not_Contact__c
  fields: { industry: Industry, employees: NumberOfEmployees }
  verify_domain: test-company.example
```

`fields` maps each name used in `icp.yaml` to the API name of an Account field.

## 7. Add one account to read

Create one Account whose Website is the `verify_domain` above, and one Contact on it with an email address.

## 8. Check, then prove

```
pnpm gtm doctor <customer>
pnpm gtm verify <customer> --source salesforce
```

`doctor` reads Salesforce's own description of Account, Contact and Task and lists anything missing, with the fix. `verify` reads the account, creates one task named "gtm-install-kit verification, safe to delete", finds it again by its marker, and records the date. You can delete the task afterwards.

## What it will not do

- It will not write to an ordinary org. To allow one, its owner puts that org's id in `crm.verify_account`.
- It will not guess between two accounts with the same website. Merge them first.
- It will not repeat a task that timed out. It looks for the marker and tells you what it found.
