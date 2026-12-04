# Staff and roles

## Roles

| Role | Can do |
|---|---|
| `user` | Play. |
| `moderator` | The **Moderation** pages: handle reports, time out or ban players, wipe a player's pixels, restore pixels from the recycle bin, answer appeals, delete pixels in an area of the map. |
| `global_moderator` | The same as a moderator. A separate name so you can tell senior staff apart. |
| `admin` | Everything a moderator can, plus the **Administration** pages: players, roles, droplets, alliances, events, staff statistics, the moderation log, notices to all players. |
| `owner` | Everything an admin can. Nobody else can change the owner: see [The owner](#the-owner). |

Two more values lock an account: `disabled` (set by an operator) and `deleted` (the player
deleted the account). Do not set them by hand.

## Make yourself the owner

Nobody is staff after the install. Create your account on the site, then:

```sh
./vibeplace.sh promote YOUR_NAME owner      # Linux, macOS
vibeplace.cmd promote YOUR_NAME owner       # Windows
```

The name is the account name, with the same capital letters. The role works at once; reload
the page.

## The owner

The owner is the person who runs the site. The role has every admin right, and it is protected:

- **Only the terminal gives it.** The role is not in the role list on the site, and the server
  refuses it from every account, the owner included. Whoever can run `vibeplace.sh` on the
  server decides who the owner is.
- **Nobody else can act on the owner.** Admins and moderators cannot change the owner's role,
  name, email, droplets or profile pictures, cannot check the recovery code or start a
  password reset, cannot wipe the owner's pixels, and cannot rename or hand over an alliance
  the owner leads. Like admins, the owner cannot be banned or timed out.
- **There is one owner.** `promote` refuses a second one. To hand the site over:

  ```sh
  ./vibeplace.sh promote OLD_OWNER admin
  ./vibeplace.sh promote NEW_OWNER owner
  ```

Admins can still look the owner up, leave a staff note and send a notice. An admin can demote
another admin, so give `admin` to few people; they cannot touch the owner.

## Promote and demote others

On the site (admins): **Administration > Users**, look the player up, change **Role**.

From the terminal:

```sh
./vibeplace.sh promote Alice moderator
./vibeplace.sh promote Alice user        # take the role away
./vibeplace.sh staff                     # list the owner, admins and moderators
```

## The staff pages

**Moderation** (moderators and admins):

- **Queue:** open reports with the reporter, the reported player, the reason, an evidence image
  and the place on the map. Resolve with Ignore, Timeout or Ban. **Wipe pixels** moves the
  reported player's pixels to the recycle bin.
- **Tickets:** every report, open and closed, with filters.
- **Recycle bin:** every batch of deleted pixels. Restore a batch, or everything of one player.
  Pixels stay restorable for 90 days (`PIXEL_APPEAL_DAYS`).
- **Appeals:** banned players can appeal on the site; answer here.
- **Bot review:** accounts flagged by the bot detectors ([bot protection](anti-bot.md)).
- **On the map: Measure area.** Pick two corners. Staff see who painted in the rectangle, with
  pixel counts, can tick players and delete their pixels there. The pixels go to the recycle
  bin. The area is limited to 4 x 4 tiles.

**Administration** (admins):

- **Dashboard:** open report counts, and a notice to one player or to everyone.
- **Users:** look up a player; change droplets, role and notes; change the display name or the
  login name; lift a ban or timeout; see the ticket history; check a recovery code; start a
  password reset.
- **Alliances:** search and inspect alliances.
- **Mods:** closed tickets per moderator for a date range.
- **Moderation log:** every staff action with who, when and what.
- **Events:** create, edit and end game events ([events and archive](events-and-archive.md)).

## A player forgot the password

1. **With email set up:** the player uses **Forgot password or username?** on the sign-in page.
   The link goes to their verified email, with their username.
2. **Without email:** every account gets a recovery code at sign-up. The player gives the code
   to an admin, who checks it under **Administration > Users** and starts a password reset.

An admin can also change a player's login name there (**Change login name**). The same rules as
at sign-up apply: 3 to 16 letters, digits, `_` or `-`, and no name that is already taken. The
player stays signed in and gets a notice with the old and the new name.

## Good practice

- Give `admin` to very few people. An admin can change any role except the owner's.
- Staff actions are logged; the log cannot be edited from the site.
- Bans are for accounts. To ban addresses, use the operator script `import-ip-list.ts`
  ([commands](commands.md)).
