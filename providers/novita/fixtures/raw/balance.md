> ## Documentation Index
>
> Fetch the complete documentation index at: https://docs.novita.ai/llms.txt
> Use this file to discover all available pages before exploring further.

# User Balance Info

> Get your account balance details: available credit, cash balance from top-ups, credit limit, pending charges, and outstanding invoices, in 1/10000 USD.

## Request Headers

**Content-Type** `string` _required_

Enum: `application/json`

**Authorization** `string` _required_

Bearer authentication format, for example: Bearer \{\{API Key}}.

## Response Parameters

**availableBalance** `string`

The user's credit balance, unit is 1/10000 USD (e.g., `10000` = \$1.00).

**cashBalance** `string`

The remaining balance of your top-up, unit is 1/10000 USD (e.g., `10000` = \$1.00).

**creditLimit** `string`

Your credit limit (i.e., the maximum amount you can owe), unit is 1/10000 USD (e.g., `10000` = \$1.00).

**pendingCharges** `string`

Pending charges, unit is 1/10000 USD. Currently defaults to `0`.

**outstandingInvoices** `string`

The amount you currently owe, unit is 1/10000 USD (e.g., `10000` = \$1.00).

```bash theme={"system"}
curl --request GET \
  --url https://api.novita.ai/openapi/v1/billing/balance/detail \
  --header 'Authorization: Bearer <API_KEY>'
```

```json 200 theme={"system"}
{
  "availableBalance": "1000000",
  "cashBalance": "800000",
  "creditLimit": "200000",
  "pendingCharges": "0",
  "outstandingInvoices": "0"
}
```

This documentation is built and hosted on [Mintlify](https://mintlify.com), a developer documentation platform.
