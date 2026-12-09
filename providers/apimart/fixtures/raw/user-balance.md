# Query User Balance

> - Query overall remaining and used credits of user account

- Get user-level balance information
- CORS support for cross-origin requests
- Real-time balance monitoring
  Get the remaining and used balance of the current user account. This endpoint returns user-level balance information, independent of specific tokens, for viewing the overall account balance.

## Authorization

**Authorization** `string` _required_
All API endpoints require Bearer Token authentication
Get your API Key:
Visit the [API Key Management Page](https://apimart.ai/keys) to get your API Key
Add it to the request header:

## Endpoints

Both endpoints have the same functionality, you can use either one.

## Response

**success** `boolean`
Whether the request was successful
**message** `string`
Error message (only returned on failure)
**remain\_balance** `float`
User remaining balance (returned on success).
**remain\_credits** `integer`
User remaining credits (returned on success).
**used\_balance** `float`
User used balance (returned on success)
**used\_credits** `float`
User used credits (returned on success)

## Token Balance vs User Balance

| Comparison  | Token Balance (`/v1/balance`)     | User Balance (`/v1/user/balance`) |
| ----------- | --------------------------------- | --------------------------------- |
| Scope       | Single token                      | Entire user account               |
| Data Source | Token's RemainQuota and UsedQuota | User's quota and used\_quota      |
| Use Case    | Monitor single API Key usage      | View overall account balance      |
| Limited By  | Token-level quota limits          | User-level quota limits           |

## Use Cases

- View overall user account balance
- Set up recharge reminders and balance alerts
- Display account balance in user dashboard

> [!NOTE]
>
> **Balance Unit Information**
>
> The unit of the balance value depends on system configuration:
>
> - **USD** - US Dollars
> - **CNY** - Chinese Yuan
> - **Tokens** - Token count

## Common Errors

| Error Message            | Cause                             | Solution                                           |
| ------------------------ | --------------------------------- | -------------------------------------------------- |
| No Authorization header  | Authorization header not provided | Add `Authorization: Bearer sk-xxxxx` header        |
| Failed to get user quota | User doesn't exist                | Check if the user associated with the token exists |
| Failed to get used quota | Database query error              | Contact admin to check system status               |

> [!WARNING]
>
> **Security Note**
>
> Your API Key is like a password. Keep it secure and don't share it with others. Always use HTTPS in production.
> This documentation is built and hosted on [Mintlify](https://mintlify.com), a developer documentation platform.
