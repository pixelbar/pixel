# Pixel privacy notice

This notice is about **Pixel**, the Pixelbar assistant bot. It says what Pixel stores about people, why, where, and for how long, and how to ask for a copy or deletion.

It lives in this public repository so anyone can read it (Discord `/help` links here). It is **not** a decision about who the data controller is (the association or the board), and it does **not** replace or extend any other Pixelbar privacy policy unless the board says so. Those questions are still for the board.

**Contact:** [bestuur@pixelbar.nl](mailto:bestuur@pixelbar.nl)

## What Pixel stores, and why

Pixel stores as little as it can. It has no database. It identifies people only by their immutable Discord user ID. Display names and handles are stored only so operators can recognise someone; Pixel never authorises on a name.

| What | Why |
| --- | --- |
| Discord user ID, membership tier, optional note, capabilities, feature restrictions and their expiry | Access control: so Pixel knows which commands you may use |
| Restaurant suggestions, notes, links and votes, with your Discord ID and display name | Everyone can see suggestions and totals. The list shows you which votes are yours |
| Wishlist items, stock reports and admin comments, with Discord IDs and display names | Friends and members see requests and reports with names. Only admins see comments. A configured alert channel also receives changes |
| Creator ID and display name, schedule name, message or poll text, timing, channels and any reminder or results settings | To post it later, if you used `/schedule` |
| Your Discord ID, display name and answer, when you press a button on an attendance poll ("who's coming") | To count the answers and show who's coming. Your name and answer are shown publicly on the poll and in its results posts, like a Discord poll's voters. Press your answer again to take it back |
| Your Discord ID and display name, when you press **Answer** on a doorbell post | Your display name is shown on the post, so others know someone's going to the door. Your Discord ID goes to pixel-phone, the doorbell service, which records who answered each call. Pixel doesn't keep the caller's phone number |
| Discord ID, display name, handle, and what you did (command name and outcome, not the words you typed) | Moderation and debugging |
| Errors, with the same identity fields when they happened during a command | Debugging |
| A `/feedback` message, with your Discord name, handle and ID | So maintainers can follow up. The message goes to Sentry user feedback |

`/whoami` privately shows your Discord ID, level, commands, active capabilities and any restrictions.

### Who can preview a scheduled post

Other members with `schedule-posts` can see your display name, schedule name, channels, timing and next message or poll before it goes out. Pixel only shows this preview if they can view **all** the channels involved, including any reminder and results channels. Only you can change or delete your schedule in `/schedule`. If you lose channel access, you can still delete it by ID and creation time without opening a preview.

## What Pixel does not store

- Ordinary Discord chat or searches in the command picker
- Votes on native Discord polls Pixel posts (Discord counts those)
- Anything Discord itself holds about your account or messages. That is Discord's data: see [Discord's privacy policy](https://discord.com/privacy)

When you open a door with `/openr open` or the gate with `/park`, Pixel asks OpenR (the building's door system) as Pixel's own account. OpenR is told which door, never who asked: who opened what is only in Pixel's logs, like any other command.

When you search with `/wiki`, Pixel sends what you typed (including what you type while it suggests pages) to Pixelbar's wiki, [wiki.pixelbar.nl](https://wiki.pixelbar.nl), to look it up. The wiki is told the words, never who asked, and Pixel doesn't log them. The wiki's own server may keep the requests in its access logs.

Pixel never logs secrets. Token-shaped strings are scrubbed from logs and Sentry. When someone sets the space open or closed with `/spacestate`, Sentry also receives what Pixel sent to the space's state API and what it answered (status and a short copy of the reply), with the credentials removed.

## Where it is kept, and for how long

| Where | How long |
| --- | --- |
| Access lists (`config/members.yaml`, `config/admins.yaml`) on the host, and the previous `members.yaml.bak` | Until you are removed. Admin IDs also live in Azure Key Vault |
| Places and votes (`data/im-hungry.yaml`) | Until withdrawn or removed. The original submitter stays on the place until it leaves the list |
| Food requests and reports (`data/food-wishlist.yaml`) | Until withdrawn or cleared. Alert messages stay in Discord until deleted |
| Scheduled posts (`data/schedules.yaml`) | Until that schedule is deleted |
| Attendance poll answers (`data/attendance.yaml`) | A week after that poll closes |
| Parking opening times (`data/parking-windows.yaml`): the admin who set each one | Until it ends, the same day at the latest |
| Parking bookings (`data/parking-bookings.yaml`): who is parked, where, since and until when | Until the booking ends, 23:59 the same day at the latest. No history is kept |
| Parking channel posts (when the channel is set): the display name of who parked, left, extended or reported a spot taken, and which spot | Until someone deletes them in Discord. Only admins should see that channel |
| Azure Files backups of those files (when Pixel runs in Azure) | 14 days |
| Pixel's rotating log file | About 14 days |
| Azure Log Analytics (cloud console logs) | 30 days (already set in Terraform; Azure's minimum) |
| Sentry (errors, Logs, User Feedback) | **30 days, intended.** Not yet applied in the Sentry project — operators must set it (see the runbook) |

These periods are what the code and Azure stack use today. The board still needs to sign them off.

## Your rights

You can ask for a copy of what Pixel holds about you, or ask for it to be deleted. Email [bestuur@pixelbar.nl](mailto:bestuur@pixelbar.nl). Say it is a Pixel privacy request and include the Discord account it is about. Operators confirm it is you (the ID must be yours), then follow the [runbook](runbook.md#privacy-requests). Under GDPR they have **one month** to respond.

Deletion removes you from Pixel's access lists and scheduled posts. Logs and Sentry entries then age out under the periods above, or operators delete them sooner when they can. Discord's own data is not Pixel's to delete.

## See also

- [Identity and access](identity-and-access.md) (why Pixel stores IDs, and how authorisation works)
- [Operations runbook](runbook.md#privacy-requests) (how operators handle a request)
