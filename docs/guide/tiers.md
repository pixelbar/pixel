# Tiers and capabilities

Want to know what you can do? Run `/whoami`. Only you see the reply.

## What comes with your tier

Each row adds to the one above it. Friend and member are paid memberships.

| Tier | Included |
| --- | --- |
| <PxTierBadge tier="guest" /> | Everyone in Discord can suggest places, vote, use Fishbot, send feedback and look things up. |
| <PxTierBadge tier="friend" /> | Add links to places, use the food wishlist and see devices shared with friends. |
| <PxTierBadge tier="member" /> | See member devices and become eligible for parking and door access. |
| <PxTierBadge tier="admin" /> | Manage Pixel, moderate lists and change access. |

## What needs a grant

A capability is an extra permission. An admin can grant it to one person or a whole level. A friend grant reaches members too.

| From | Capability | Lets you |
| --- | --- | --- |
| Friend | `schedule-posts` | [Schedule posts](/commands#scheduled-posts) in channels where you can post |
| Friend | `doorbell` | Answer a call when you’re going to the door |
| Friend | `ha-lights` | Switch lights |
| Member | `ha-switches` | Control switches and sockets |
| Member | `ha-doors` | Lock or unlock a door |
| Member | `openr` | Open a building door |
| Member | `parking` | [Book a spot](/commands#parking) and use the gate |
| Admin | `ha-admin` | Control all listed devices. Individual grant only |

Each [Home Assistant device](/commands#home-assistant) still has its own minimum tier and allowed actions.

## Why a command might be missing

An admin can restrict one feature for a while or until they lift it. Your other access stays the same.

<PxPanel
 command="/whoami"
 :embeds="[{title:'Example friend',fields:[
 {name:'Access level',value:'Friend of Pixelbar'},
 {name:'Discord ID',value:'100000000000000003'},
 {name:'Commands',value:'/events · /feedback · /food · /ha · /help · /im-hungry · /info · /ping · /schedule · /status · /whoami · /wiki'},
 {name:'Active capabilities',value:'schedule-posts'},
 {name:'Restrictions',value:'Fishbot until lifted'}
 ]}]"
 caption="This friend can schedule posts. Fishbot is restricted, so it’s missing from their command list."
/>

Discord may still suggest commands you can’t use. Check `/help` or ask an admin to review your access.
