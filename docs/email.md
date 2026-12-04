# Email

With email, players can verify an address and reset a forgotten password themselves. Without
it the site works, but a forgotten password needs an admin and the player's recovery code
([staff and roles](staff-and-roles.md#a-player-forgot-the-password)).

vibeplace sends mail through any SMTP service. You need the service's server name, port, user
name and password.

## Set it up

Run `./vibeplace.sh setup` and answer **y** to "Set up email now", or edit `app.env`:

```
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_USER=your-user
SMTP_PASS=your-password
SMTP_FROM="My Place <no-reply@play.example.com>"
```

Use `SMTP_PORT=465` with `SMTP_SECURE=1` if your service wants TLS from the first byte. Then
`./vibeplace.sh restart`.

## Choosing a service

Any transactional mail service works: Resend, Brevo, Mailgun, Postmark, Amazon SES and others
have free or cheap plans. Whatever you choose:

1. Add your domain at the service and create the DNS records it shows you (SPF, DKIM). Mail
   from an unverified domain goes to junk or is refused.
2. Create an SMTP credential or API key there and use it as `SMTP_PASS`.
3. Use a sender address on the verified domain in `SMTP_FROM`.

Example, Resend: `SMTP_HOST=smtp.resend.com`, `SMTP_PORT=587`, `SMTP_USER=resend`,
`SMTP_PASS=` your API key.

A personal mailbox (Gmail, Outlook) is not a good sender: low limits, and the provider may
lock the account.

## How it behaves

- A reset link goes only to a **verified** address. Players verify under **Account settings**.
  Accounts without a verified address get a notice in their inbox on the site.
- The reset mail includes the username, so it also answers "what was my name?".
- The "email sent" page says the same thing whether or not the address exists, so nobody can
  test which addresses have accounts.
- Throwaway addresses (temp-mail services) are refused. `DISPOSABLE_EMAIL_REFRESH=1` keeps the
  list fresh with a weekly download of a public list; well-known providers can never be blocked.
- Stored addresses are encrypted with `EMAIL_ENCRYPTION_KEY`. Never change that key once
  players have emails, and keep it with your backups.
- In test mode without SMTP, links are written to the server log instead of being sent
  (`./vibeplace.sh logs`).

## Test it

1. Sign in, open **Account settings**, add your email and press verify.
2. The mail should arrive within a minute. Look in the junk folder too.
3. Sign out and try **Forgot password or username?**.

Nothing arrives? `./vibeplace.sh logs` shows the SMTP error. Most often: a wrong password, a
sender address on a domain that is not verified, or a service that is still in its test mode.
