# Tiers and capabilities

Want to know what you can do? Run `/whoami`. Only you see the reply.

## What comes with your tier

Each row adds to the one above it. Friend and member are paid memberships.

| Tier | Included |
| --- | --- |
| <PxTierBadge tier="guest" /> | Everyone in Discord can suggest places, vote, use Fishbot, send feedback and look things up. |
| <PxTierBadge tier="friend" /> | Add links to places, use the food wishlist and see devices shared with friends. |
| <PxTierBadge tier="member" /> | See member devices and become eligible for parking and door access. |
| <PxTierBadge tier="admin" /> | Manage Pixel, moderate lists and inherit every active capability. |

## Capability matrix {#capability-matrix}

**Yes** means it’s included. **Grant** means an admin needs to give it to you or your tier. A dash means it’s unavailable. Friend grants also reach members.

<PxAccessMatrix />

Each [Home Assistant device](/commands#home-assistant) still has its own minimum tier and allowed actions. The gate needs a parking booking. You can [schedule posts](/commands#scheduled-posts) only where you can post yourself.

## Why a command might be missing

Admins can restrict `/im-hungry`, `/food`, `/fishbot`, `/feedback` or attendance voting for one person. Restrictions last a day, a week, 30 days or until lifted.

A personal revocation takes priority over an inherited grant, even for admins.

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
