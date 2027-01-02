---
outline: [2, 4]
pageClass: px-commands-page
---

# Commands

Every command Pixel answers in Discord, grouped by who can use it. Each card shows the lowest tier it needs, how it replies, and any capability it needs on top.

Required options end in a colon, like `device:`. Optional ones are in brackets, like `[topic:]`. Discord lists the options as you type.

## For everyone

<PxCommand sig="/help" tier="guest" reply="private">

Lists the commands available to you now.

</PxCommand>

<PxCommand sig="/status" tier="guest" reply="public">

Whether Pixelbar is open right now, and for how long. Pixel reads the switch in the space through the SpaceAPI.

</PxCommand>

<PxCommand sig="/events" tier="guest" reply="public">

What's coming up at Pixelbar, from the Discord server's scheduled events. Times are in the space's time zone.

</PxCommand>

<PxCommand sig="/info [topic:]" tier="guest" reply="public" :options="{ '[topic:]': 'Pick a topic, such as address, contact, membership, rules or visiting. Leave it out to see the list, which only you see.' }">

Short answers about Pixelbar: where it is, visiting, membership, the house rules and how to get in touch. Each answer links to the full page on pixelbar.nl.

</PxCommand>

<PxCommand sig="/wiki [query:]" tier="guest" reply="public" autocomplete :options="{ '[query:]': 'What to look for. Start typing for page titles. Leave it out to see the top pages, which only you see.' }">

Searches Pixelbar's [wiki](https://wiki.pixelbar.nl) and lists the matching pages as links, with a button to see every result on the wiki. Words match whole words first, then as the start of a word, so `clean` finds Cleaning. Without a query, or when nothing matches, it replies privately with buttons for the wiki's top pages: the ones its main page links to.

</PxCommand>

<PxCommand sig="/whoami" tier="guest" reply="private">

Your tier, Discord ID, available commands, active capabilities and any restrictions. [See an example](/guide/tiers#why-a-command-might-be-missing).

</PxCommand>

<PxCommand sig="/ping" tier="guest" reply="public">

Checks that Pixel is alive.

</PxCommand>

<PxCommand sig="/feedback message:" tier="guest" reply="private" :options="{ 'message:': 'What you\'d like to tell the maintainers, 3 to 1000 characters.' }">

Sends a message to Pixel's maintainers, with your Discord name and ID so they can follow up. Your message and username may be made public, so don't include anything private. You can send a few at once, then one every ten minutes. What Pixel keeps is in the [privacy notice](/privacy).

</PxCommand>

### Fishbot

A little QuakeNet nostalgia. Pixel keeps the original Fishbot replies, including their old-school language. These commands answer publicly; help and unknown phrases are private. Pixel only answers slash commands and does not read the channel's conversation.

<PxCommand :level="4" sig="/fishbot say [phrase:]" tier="guest" reply="public" autocomplete :options="{ '[phrase:]': 'A classic phrase, such as fish, hello fishbot, spoon or moo?. Start typing for suggestions; leave empty for private help.' }">

Try a classic Fishbot phrase. Matching ignores case and extra spaces, but requires the whole phrase. Fish go m00!

</PxCommand>

<PxCommand :level="4" sig="/fishbot trout user:" tier="guest" reply="public" :options="{ 'user:': 'Pick the person (or bot) to trout. Nobody gets pinged.' }">

Slap someone around a bit with a large trout. Purely theatrical.

</PxCommand>

<PxCommand :level="4" sig="/fishbot feed" tier="guest" reply="public">

Feed Fishbot hundreds and thousands.

</PxCommand>

<PxCommand :level="4" sig="/fishbot pet" tier="guest" reply="public">

Give Fishbot a friendly stroke.

</PxCommand>

<PxCommand :level="4" sig="/fishbot cookie" tier="guest" reply="public">

Sneak a cookie away from Fishbot.

</PxCommand>

### Places to eat

<PxCommand :level="4" sig="/im-hungry" tier="guest" reply="private">

Vote for nearby places to eat or suggest one. Friends and members can include a map or menu link.

</PxCommand>

<PxPanel
	command="/im-hungry"
	:embeds="[{ title: 'I\'m hungry', lines: ['Good places to eat near the hackerspace. Add one, vote for favourites, and the list rises by votes. This is distinct from `/food`, which is snacks stocked in the space.'] }, { title: 'Places', lines: ['• **Wok to Walk** · 3 votes · you voted', '  Thai · 5 min walk', '  https://maps.example/wok', '• **Bagels & Beans** · 1 vote', '  Coffee and sandwiches'] }]"
	:rows="[[{ select: 'Vote for a place…' }], [{ label: 'Add a place', style: 'success' }, { label: 'Remove my vote…' }], [{ label: 'Refresh' }]]"
	caption="The places list ranked by votes, with Vote, Add and Remove my vote."
/>

**Add a place** counts as your first vote. Each person gets one vote per place. **Remove my vote…** drops the place if yours was the last vote. Admins can remove a place or clear the list.

## Friends and members {#members}

### Food at the space

<PxCommand :level="4" sig="/food" tier="friend" reply="private">

Ask for snacks, back someone else's request or report an empty shelf. People who can open the list see who asked. **Clear my items…** lets you withdraw a request or report.

</PxCommand>

<PxPanel
 command="/food"
 :embeds="[{title:'Food',lines:['The wishlist is for food you’d like the hackerspace to stock.']},{title:'Wishlist',lines:['• **Pretzels** (requested by Example member)']}]"
 :rows="[[{select:'+1 an existing item…'}],[{label:'Add wishlist item',style:'success'},{label:'Report out of stock',style:'danger'},{label:'Clear my items…'}],[{label:'Refresh'}]]"
 caption="The food wishlist. Choose an item to add your name, or report a shortage."
/>

### Home Assistant

Lights, switches and doors in the space. You only ever see the devices you're allowed to see, and you only get buttons for what you may change. Pixel checks again on every press, whatever the panel showed.

<PxCommand :level="4" sig="/ha [device:]" tier="friend" reply="private" autocomplete :caps="['ha-lights', 'ha-switches', 'ha-doors', 'ha-admin']" :options="{ '[device:]': 'Go straight to one device. Only the ones you may see are offered. Leave it out to choose from the list.' }">

Opens the Home Assistant devices you may see, with their state. Friends with a grant can control lights. Switches and doors need membership and a grant. Pixel admins inherit `ha-admin`. Device rules and personal revocations still apply.

</PxCommand>

The list groups the devices by kind, with each one's state as Home Assistant reports it right now. Pick one from the menu to see more, or to change it.

<PxPanel
	command="/ha"
	:embeds="[{ title: 'Devices', lines: ['Choose a device below to see more, or to change it.'], fields: [{ name: 'Lights · 2', value: 'example-light on · example-sign off' }, { name: 'Door · 1', value: 'example-door locked' }, { name: 'Sensor · 1', value: 'example-temperature 21.5 °C' }] }]"
	:rows="[[{ select: 'Choose a device…' }], [{ label: 'Refresh' }]]"
	caption="The list: the devices you may see, grouped by kind, with a menu to pick one."
/>

A device shows its live state, when it last changed and a few details for its kind. There's a button for each thing you may do to it. The one it's already at is greyed out.

<PxPanel
	command="/ha"
	:embeds="[{ title: 'example-light', lines: ['The light over the workbench'], fields: [{ name: 'State', value: 'on', inline: true }, { name: 'Kind', value: 'Light', inline: true }, { name: 'Last changed', value: '2h 0m ago', inline: true }, { name: 'Brightness', value: '50%', inline: true }] }]"
	:rows="[[{ label: 'On', style: 'primary', disabled: true }, { label: 'Off', style: 'primary' }, { label: 'Toggle', style: 'primary' }], [{ label: '← All devices' }, { label: 'Refresh' }]]"
	caption="A light that's on, for someone who may switch lights: On is greyed out, Off and Toggle are there."
/>

Pressing one sends it once, then says what really happened above the device's fresh state: done, already there, still working, nothing changed, or that it couldn't confirm. Pixel never sends it again by itself.

<PxPanel
	command="/ha"
	:embeds="[{ title: 'Done', lines: ['**example-light** is now off (it was on).'] }, { title: 'example-light', lines: ['The light over the workbench'], fields: [{ name: 'State', value: 'off', inline: true }, { name: 'Kind', value: 'Light', inline: true }, { name: 'Last changed', value: '0m ago', inline: true }] }]"
	:rows="[[{ label: 'On', style: 'primary' }, { label: 'Off', style: 'primary', disabled: true }, { label: 'Toggle', style: 'primary' }], [{ label: '← All devices' }, { label: 'Refresh' }]]"
	caption="After pressing Off: what happened, then the light's state now."
/>

A door has **Lock** and **Unlock**, for members with `ha-doors` or `ha-admin`. Pixel never unlatches a door. While door control is off, a door shows no buttons and says why.

<PxPanel
	command="/ha"
	:embeds="[{ title: 'example-door', lines: ['The front door'], fields: [{ name: 'State', value: 'locked', inline: true }, { name: 'Kind', value: 'Door', inline: true }, { name: 'Last changed', value: '3h 0m ago', inline: true }] }]"
	:rows="[[{ label: 'Lock', style: 'primary', disabled: true }, { label: 'Unlock', style: 'primary' }], [{ label: '← All devices' }, { label: 'Refresh' }]]"
	caption="A locked door, for a member with ha-doors: Unlock is the only thing to do."
/>

### Scheduled posts

Messages, polls and attendance polls that Pixel posts in a channel, once or on a repeat. These need the `schedule-posts` capability, and you can only schedule in channels you can post in yourself. Times are in Europe/Amsterdam.

<PxCommand :level="4" sig="/schedule" tier="friend" reply="private" :caps="['schedule-posts']">

Opens your scheduled posts. Everything else is buttons, menus and forms in Pixel's reply, so there's nothing to remember. The buttons stop working after 15 minutes or when Pixel restarts: run `/schedule` again.

</PxCommand>

The menu lists schedules soonest first. You can preview a schedule only if you can see its post channel and any reminder and results channels. Pixel checks again when you pick one. Other people with the same access can preview yours too.

If you lose access, choose **Delete an unavailable schedule…**. Pick your schedule by creation time and ID, then confirm with **Delete schedule**.

<PxPanel
	command="/schedule"
	:embeds="[{ title: 'Scheduled posts', lines: ['**3** scheduled · **2** yours · **1** paused', 'Choose one to see what it will post, change it or delete it.', 'Times are in Europe/Amsterdam. Review your draft before saving.', '**Weeknight** and **Weekend** start weekly attendance polls with reminders and results.'] }]"
	:rows="[[{ select: 'Choose a schedule…' }], [{ label: 'New message', style: 'primary' }, { label: 'New poll' }, { label: 'New attendance poll' }], [{ label: 'Weeknight (Mon→Wed)' }, { label: 'Weekend (Fri→Sun)' }]]"
	caption="Choose a schedule, start a new message or poll, or use a weekly attendance preset."
/>

Choose **New message**, **New poll** or **New attendance poll**. One form asks where to post, what to say and when to send it. For polls, enter the question, answers and voting deadline in the same form.

In **Post when**, type a day and time for a single post or include how often it repeats. All times are in Europe/Amsterdam.

| To post | Enter |
| --- | --- |
| Once | `tomorrow noon`, `Fri 9am` or `in 1 hour` |
| Every week | `every Mon, Wed at 09:00` |
| Every two weeks | `every other Friday at 09:00` |
| Monthly | `monthly on the 14th at 09:00` |
| Every two months | `every 2 months on the 14th at 09:00` |

`Wed midnight` means the end of Wednesday, the same as `Thu 00:00`. For a monthly repeat, use `00:00` on the date when the new day starts.

For **Voting closes**, enter a whole-hour duration from `1 hour` to `32 days`. Attendance polls also accept a weekday and time together, like `Wednesday 17:00`. Pixel uses the next matching time after each post. If it posts on Wednesday at 19:00, that deadline falls on **the following Wednesday**.

<PxModal
	title="New attendance poll"
	:fields="[
		{ label: 'Channel', hint: 'The poll, reminders and results go here. You can change their channels in Poll options.', kind: 'picker', value: '#general' },
		{ label: 'Question', hint: 'Use {{date}} for the posting date or {{date+2}} for two days later.', kind: 'text', value: 'Who\'s coming?', filled: true },
		{ label: 'Answers, one per line', hint: '1–5 buttons, up to 40 characters each. The first counts as coming unless changed in Poll options.', kind: 'paragraph', value: 'Coming\nNot coming', filled: true },
		{ label: 'Post when', hint: 'In Europe/Amsterdam. Use “Fri 9am” once, “every Fri 9am” weekly or “monthly 14th 9am”.', kind: 'text', value: 'Every Monday at 09:00', filled: true },
		{ label: 'Voting closes', hint: 'Use “1 day” for 24 hours after posting or “Wed 17:00” for the next Wednesday at 17:00.', kind: 'text', value: 'Wednesday 17:00', filled: true },
	]"
	caption="The Weeknight preset asks who's coming in #general every Monday at 09:00. Voting closes on Wednesday at 17:00."
/>

**Submit** opens a private preview. Check the next posting date and, for polls, the closing date. Pixel fills in tokens like <code v-pre>{{date}}</code> for that post. If a check fails, **Fix it** reopens the form with your answers. If Pixel temporarily cannot check channel access, **Try again** checks the draft without saving. Use **Edit details** to make changes or **Save** to confirm.

<PxPanel
	command="/schedule"
	:content="['Pizza night tonight! Doors open at 19:00.']"
	:embeds="[{ title: 'New message', lines: ['Would post every Wednesday at **19:00** in #general, next on **Wed 14 Oct**', '', 'Above is what it will post, with dates filled in. Pings don\'t fire here.', 'Nothing is saved until you press **Save**.'] }]"
	:rows="[[{ label: 'Edit details' }, { label: 'Mention someone…' }, { label: 'Rename' }], [{ label: 'Save', style: 'success' }, { label: 'Cancel' }]]"
	caption="The message preview shows the next post. Edit details opens the same form again. Save confirms the schedule."
/>

For a regular poll, **Poll options** lets you allow **Several answers** per voter and set **Reminders**. Choose a time and channel for a daily link while voting is open. Clear the time to stop reminders.

**Mentions.** A message pings the people (`<@id>`) and roles (`<@&id>`) in it, and `@everyone` or `@here` if you could use those in that channel yourself. Typing `@name` in the form stays plain text, because Discord only turns it into a mention in the chat box, so use **Mention someone…** to pick a person: it adds their mention to the end of the message, and you can move it in **Edit details**. When the post goes out, Pixel checks again what you may ping there: if you can no longer post in that channel, or have left the server, nobody is pinged. A role only pings if it's set to be mentionable, or Pixel has Mention Everyone in that channel. Polls and attendance polls never ping.

**Save** checks your current permissions for the post, reminders and results, then saves the schedule. A schedule shows the same summary line, what it will post next and its next few times. The list shows each schedule's next run and its last outcome (posted, skipped, failed or paused). If you made it, you can **Edit** it (the same form with your saved settings), **Pause** or **Resume** it, and **Delete** it (Pixel asks first). Someone else's is read-only.

<PxPanel
	command="/schedule"
	:content="['Pizza night tonight! Doors open at 19:00.']"
	:embeds="[{ title: 'Pizza night tonight! Doors open at 19:00.', lines: ['Posts every Wednesday at **19:00** in #general, next on **Wed 14 Oct**', 'Made by you.', '', 'Above is what it will post next time, with dates filled in. Pings don\'t fire here.'], fields: [{ name: 'Channel', value: '#general', inline: true }, { name: 'Repeats', value: 'Weekly on Wednesday', inline: true }, { name: 'What', value: 'A message' }] }]"
	:rows="[[{ label: 'Edit', style: 'primary' }, { label: 'Pause' }, { label: 'Delete', style: 'danger' }], [{ label: '← All schedules' }]]"
	caption="One of your schedules: summary line, with Edit, Pause and Delete."
/>

#### Attendance polls

An **attendance poll** shows how many people are coming. Each answer becomes a button. Start with **New attendance poll** for a question and two editable answers, or choose a preset on the main list.

- **Weeknight (Mon→Wed)** posts every Monday at 09:00 and closes Wednesday at 17:00.
- **Weekend (Fri→Sun)** posts every Friday at 09:00 and closes Sunday at 17:00.

Both presets remind people daily at 12:00, post totals at 16:00 on the closing day and post final totals when voting closes. They use the poll channel unless you choose another. Adjust these settings in **Poll options** before saving. You can also choose which answers count as coming. The first one counts by default.

**Colours** picks each answer's button colour: grey (the default), blue, green or red. **Results** picks a channel for the totals: the totals so far at a time on the day it closes (say `17:00` for a poll open until midnight), and the final totals when it closes. You write what they say, with <code v-pre>{{count}}</code>, <code v-pre>{{names}}</code>, <code v-pre>{{question}}</code>, <code v-pre>{{link}}</code> and the date tokens, for example <code v-pre>Poll is closed - {{count}} people are coming to the Pixelbar!</code> In the poll's own channel they're posted as replies to the poll; in another channel, use <code v-pre>{{link}}</code> to point back to it. Leave Results off and the totals only show on the poll. Turn on **Reminders** to send a daily link while voting is open. Clear the reminder time to turn it off.

<PxPanel
	command="/schedule"
	:content="['🗳️ **Who\'s coming on Friday?**', '', '**Coming**: 3 · Ada, Sam and Kim', '**Not coming**: 1 · Robin', '', 'Open until Fri 6 Nov 2026, 23:59. Press an answer to pick it, and again to take it back.']"
	:rows="[[{ label: 'Coming' }, { label: 'Not coming' }]]"
	caption="The poll in the channel: each answer's total and who picked it, with a button per answer."
/>

Anyone in the server can answer, once: pressing another answer switches, and pressing yours again takes it back. Pixel tells you privately what you picked. Your name shows on the poll and in its results, like a Discord poll's voters. The buttons keep working when Pixel restarts, and go when the poll closes.

### The doorbell

When someone rings the Pixelbar doorbell, Pixel posts "🔔 Someone's at the door!" in the doorbell channel with an **Answer** button, for about 15 seconds. There's no command: it's the button. Answering needs a friend or member membership and the `doorbell` capability.

- **Answer** tells the doorbell someone's coming (it picks up and plays a message to the visitor), so press it only if you're going to the door. Pixel answers you privately: "You're on it!", "Already answered by …" (someone else, or the button in the space, was first), or "Too late" when it has stopped ringing.
- The post then says who answered (your display name), or that nobody did, and the button goes.

## Members only

### Parking

Getting a parking spot at the gate. These need the `parking` capability. Every reply is private, and every booking ends at 23:59.

<PxCommand :level="4" sig="/park [for:]" tier="member" reply="private" autocomplete :caps="['parking']" :options="{ '[for:]': 'How long, such as 30m, 2h30, until 17:00 or rest of day. Books straight away. Leave it out to choose on buttons.' }">

Opens your parking panel. Everything else is buttons. `/park for:` books straight away, for when you're at the gate and know how long. As you type, the suggestions show when each length would end (`2h → until 12:30`).

</PxCommand>

When you're not parked, pick how long. The lengths come from the parking settings, and ones that won't fit right now are greyed out. **Another length…** takes any other. Pixel gives you a spot that's free for that whole time, opens the gate and says where to park: Pixelbar's own spot first, then the borrowed spot that fits most tightly. If nothing fits, the gate stays shut and Pixel offers the longest stay that would. Every panel shows who's in which spot.

<PxPanel
	command="/park"
	:embeds="[{ title: 'Parking', lines: ['How long do you need? Pixel finds a spot that\'s free for that whole time, opens the gate and says where to park.'] }, { title: 'Free', lines: ['**ours** (Next to the gate): free · open until 23:59 (13h 59m left)'] }, { title: 'Taken', lines: ['**neighbour-1**: taken by Another member since 09:30, until about 11:30 · open until 14:00 (4h left)'] }]"
	:rows="[[{ label: 'Park for 30m' }, { label: 'Park for 1h' }, { label: 'Park for 2h' }, { label: 'Park for 4h' }, { label: 'Park until 23:59' }], [{ label: 'Another length…' }], [{ label: 'Refresh' }]]"
	caption="Not parked: a button for each length, and which spots are free, taken or closed."
/>

Once you're parked, the panel says where. **Open the gate** makes a new request. If the result is uncertain, check the gate before trying again. **Leave** frees your spot when you go. The **Stay … longer** buttons only offer what fits before the spot closes, or 23:59.

<PxPanel
	command="/park"
	:embeds="[{ title: 'Parking', lines: ['Park in **ours** (Next to the gate). It\'s yours until 12:00.', 'The gate is opening.', 'I\'ll DM you 15 minutes before it ends (that needs DMs from server members on).', 'Press **Leave** when you go.'] }, { title: 'Free', lines: ['**neighbour-1**: free · open until 14:00 (4h left)'] }, { title: 'Taken', lines: ['**ours** (Next to the gate): taken by Example member since 10:00, until about 12:00 · open until 23:59 (13h 59m left)'] }]"
	:rows="[[{ label: 'Open the gate', style: 'primary' }, { label: 'Leave' }, { label: 'Someone\'s in my spot' }], [{ label: 'Stay 30m longer' }, { label: 'Stay 1h longer' }, { label: 'Stay 2h longer' }, { label: 'Stay 4h longer' }, { label: 'Stay until 23:59' }], [{ label: 'Refresh' }]]"
	caption="Parked: where to park, the gate, staying longer, a taken spot and leaving."
/>

If someone else is in your spot, **Someone's in my spot** shows what Pixel will do before it does it. If another spot is free for the rest of your time, it moves you there. If none is, it ends your booking and reports it to the board. Either way your spot is closed until the end of the day, so nobody else is sent there.

<PxPanel
	command="/park"
	:embeds="[{ title: 'Parking', lines: ['Sorry about that. **neighbour-1** is free for the rest of your time, until 12:00.', 'Move there, and I\'ll close **ours** until 23:59 and tell the admins.'] }]"
	:rows="[[{ label: 'Move to neighbour-1', style: 'primary' }, { label: 'Cancel' }]]"
	caption="Someone's in my spot: Pixel offers a free spot before moving you."
/>

Pixel DMs you 15 minutes before your time is up, saying how much longer you could stay, and ends your booking 5 minutes after it if you haven't left or stayed longer, so keep DMs from server members on.

### Doors

The building's doors, through OpenR. This needs the `openr` capability. The parking gate isn't here: `/park` opens it.

<PxCommand :level="4" sig="/openr open door:" tier="member" reply="private" autocomplete :caps="['openr']" :options="{ 'door:': 'Which door.' }">

Opens one of the building's doors. Pixel asks once. If the result is uncertain, check the door before trying again. Door control must be on.

</PxCommand>

## Admin

For Pixel's operators. Every reply is private, and every change is recorded. How to use them is in the [runbook](/maintainers/runbook).

<PxCommand sig="/admin" tier="admin" reply="private">

Opens the admin panel: Pixel's health, with sections for people and their access levels, capabilities, Discord roles, announcements, doors, the doorbell, OpenR and parking.

</PxCommand>

`/admin` has no subcommands or options. Everything is buttons, menus and forms in its reply. The first panel shows Pixel's version, where it runs, its uptime, how many admins, members and friends there are, and the state of Discord roles, Home Assistant, OpenR and door control. From there:

- **Go to…** opens one of the sections below.
- **Reload the access lists** re-reads the member and admin lists and the Home Assistant devices after someone edited them by hand, and says what changed.
- **Refresh** shows the status again.

Changes that are hard to undo ask first. Changes to a person's level or capabilities, and to what a level gets, ask for an optional reason for the audit log. **← Admin** in every section goes back to the first panel.

### People {#admin-people}

One person's level, capabilities and Discord roles. **Look someone up…** asks who, then shows their level, where it comes from, what they hold and their roles.

- **Restrictions…** limits one feature for 24 hours, 7 days, 30 days or until lifted. Pick **Lift restriction** to end it early. This works for guests too.
- **Change level…**: make them a member, a friend or a guest. Guests keep access to community features. Admins can't be changed from Discord.
- **Grant capabilities…** and **Revoke capabilities…**: menus of the capabilities they don't hold, and the ones they do. Revoking one they get from their level takes it away from them alone. Pixel DMs them about a grant or revoke.
- **Sync their Discord roles**: sets their roles to match their level.
- **Capabilities in detail**: the capabilities they hold, in full.

### Access & permissions {#admin-capabilities}

[Compare access by tier](/guide/tiers#capability-matrix). Admins inherit every active capability. See the number of people with each active grant and how many restrictions are in effect. **What friends get** and **What members get** show what a level grants, with menus to grant a capability to everyone at that level, or take it back. What friends get, members get too. A level change DMs nobody.

### Discord roles {#admin-roles}

Whether Pixel's levels are mirrored to Discord roles. **Sync everyone** sets the roles to match Pixel's lists for everyone in them. People who hold a role but aren't listed aren't touched.

### Announcements {#admin-announcements}

The channels where Pixel announces that the space opened or closed, and where it posts a new version's changelog, and whether each is posting. **Add open/closed…** picks a channel you can post in and a style:

- **Live**: one post per opening, edited when it closes.
- **Timeline**: a new post for every open and close.
- **Single**: only the latest; the old post is deleted.

**Add a release channel…** picks a channel for each new Pixel version's changelog (posted once per version). **Stop open/closed in…** and **Stop release notes in…** remove a channel. Changes take effect at once.

### Doors {#admin-doors}

Pixel restores the last saved setting even after a crash. Without a valid setting, door control starts **off**. **Switch door control on** enables Home Assistant doors, OpenR doors and the parking gate together.

**Switch door control off…** asks for confirmation. **Switch it off** blocks new requests and cancels any that Pixel hasn't sent yet. Requests already sent may still take effect. Check the physical doors and gate.

If Pixel can't save the setting, it keeps control off in memory and tries to DM every admin. **Shut down Pixel** and [check the saved setting](runbook.md#door-control-after-deployment-or-restart) before restarting. An older **on** could still be saved.

### Doorbell {#admin-doorbell}

Only shown where the doorbell is connected. Where Pixel posts the doorbell.

- **Set the channel…** / **Change the channel…**: pick a channel you can post in yourself, and that Pixel can post in. Everyone who can see it sees when someone's at the door, and who answered.
- **Stop posting**: the doorbell isn't posted any more. The button in the space still works.

Who may answer is the `doorbell` capability: grant it to friends (which reaches members too) with **Access & permissions** → **What friends get**.

### OpenR {#admin-openr}

Only shown where OpenR is set up. Whether Pixel is logged in to OpenR, and each door's status.

- **Log in**: Pixel logs in, and OpenR emails a code.
- **Enter the code…**: finishes logging in with that code. It's never logged.
- **Log out…** (Pixel asks first): nobody can open a door through OpenR until an admin logs in again.

### Parking {#admin-parking}

Every spot, whether it's open, until when, and who's in it, 25 spots to a page.

- **Manage a spot…**: opens one spot, below.
- **Open spots…**: opens borrowed spots, from and until a time (now until the reset, unless you change it).
- **Close spots…**: ends a borrowed spot's opening for today, or closes Pixelbar's own spot until a time you pick.
- **Add a spot**: a name, a description shown to people who park, and its kind: **Permanent** (Pixelbar's own, open every day until the reset) or **Borrowed** (closed until an admin opens it).
- **Settings**: how many minutes before the end Pixel reminds people, how long after the end it ends a booking, the daily reset when every booking ends, and the lengths `/park` offers.

One spot's panel has:

- **Open…** and **Close for today** for a borrowed spot, or **Close…** and **Open again** for Pixelbar's own.
- **Edit…**: where it is (shown to people who park) and its kind.
- **Remove…** (Pixel asks first): the spot and its opening times go. This can't be undone.
- **Free the spot…**: ends the booking of someone who left without pressing **Leave**.
- **Give it to someone…**: books it for the person who is parked there, for how long you say (such as `2h`, `until 17:00` or `rest of day`), or until the spot closes if you leave it empty. They get a DM, and a booking they had elsewhere ends. Pixel won't take a spot from someone still booked into it unless you go ahead when it asks.

How to use these day to day is in the [runbook](/maintainers/runbook).
