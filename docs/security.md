# Security checklist

Before you invite players to a public site:

- [ ] **HTTPS only.** Use one of the three domain setups ([custom domain](custom-domain.md)).
      Never run a public site in test mode (`APP_MODE=development`).
- [ ] **The site's plain http port is not public.** Keep `BIND_ADDRESS=127.0.0.1` in `.env` when a proxy or
      a tunnel is in front. Docker ignores `ufw` for published ports, so this line is the guard.
- [ ] **The visitor address settings match the setup.** The installer sets both:
      `CLIENT_ADDRESS` in `.env` (`direct`, `proxy` or `cloudflare`) and `TRUST_PROXY_HEADERS`
      in `app.env` (`cloudflare` for a tunnel, else `true`). Run the setup again when you
      change how people reach the site. A wrong value lets visitors fake their address and
      dodge bans and limits.
- [ ] **Backups exist, off the machine, and one was restored as a test** ([backups](backups.md)).
- [ ] **The settings files are private.** `.env`, `app.env`, the `instances` folder and the
      backup folders hold passwords and keys. Do not commit them, do not paste them into chats.
- [ ] **Few admins.** An admin can change any role and any balance, except the owner's.
- [ ] **The human check is on** for a public site ([bot protection](anti-bot.md)).
- [ ] **Email is set up**, so players can recover accounts without staff ([email](email.md)).
- [ ] **The machine updates itself.** On Ubuntu: `sudo apt install unattended-upgrades`.
- [ ] **SSH uses keys, not passwords,** if the server is reachable from the internet.

## How the stack is locked down

- The database and the app have no published port. Visitors reach only the front proxy.
- The app and the share service run as a normal user, with a read-only file system, no Linux
  capabilities and no way to gain privileges. They can write only to their own volumes
  (archive, event media, share codes).
- Each [instance](instances.md) has its own network, database, volumes and secrets. One
  instance cannot read the data of another.
- Passwords are stored as bcrypt hashes. Emails are encrypted at rest.
- Sessions are signed cookies (`HttpOnly`, `SameSite=Lax`, `Secure` in production).
- Writes from other sites are refused (CSRF), and every answer carries security headers.
- The installer generates every secret on your machine; nothing is shared with anyone.

## Report a vulnerability

Please do not open a public issue for a security problem. Use **Security > Report a
vulnerability** on the repository page (GitHub private reporting).
