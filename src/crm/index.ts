import type { Customer } from '../fit/rules.ts';
import { HubSpotCrm } from './hubspot.ts';
import { LocalCrm } from './local.ts';
import { SalesforceApi } from './salesforce-api.ts';
import { SalesforceCrm } from './salesforce.ts';
import { CrmError, type Crm } from './types.ts';

export function connectCrm(customer: Customer): Crm {
  const { crm } = customer.config;
  if (crm.adapter === 'local') return new LocalCrm(customer.dir);
  if (crm.adapter === 'salesforce') {
    const [domain, clientId, clientSecret] = [process.env['SALESFORCE_DOMAIN'], process.env['SALESFORCE_CLIENT_ID'], process.env['SALESFORCE_CLIENT_SECRET']];
    if (!domain || !clientId || !clientSecret) throw new CrmError('SALESFORCE_DOMAIN, SALESFORCE_CLIENT_ID and SALESFORCE_CLIENT_SECRET are not all set. Fix: copy .env.example to .env and follow docs/SALESFORCE-SETUP.md', true);
    return new SalesforceCrm({ fields: crm.fields, doNotContactField: crm.do_not_contact_field, markerField: crm.marker_field, api: new SalesforceApi({ domain: domain.trim().toLowerCase(), clientId, clientSecret }) });
  }
  const key = process.env['HUBSPOT_SERVICE_KEY'];
  if (!key) throw new CrmError('HUBSPOT_SERVICE_KEY is not set. Fix: copy .env.example to .env and add a HubSpot service key', true);
  return new HubSpotCrm({ fields: crm.fields, doNotContactProperty: crm.do_not_contact_property, markerProperty: crm.marker_property, key });
}
