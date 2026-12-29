<script setup lang="ts">
import { ref } from "vue";
import { rows, tiers } from "../access-matrix";

const compare = ref(false);
</script>

<template>
	<div class="px-matrix">
		<label><input v-model="compare" type="checkbox" /> Show access before this update</label>
		<table aria-label="Access by tier before personal restrictions or revocations">
			<thead>
				<tr>
					<th scope="col">Feature</th>
					<th v-for="tier in tiers" :key="tier" scope="col">{{ tier }}</th>
				</tr>
			</thead>
			<tbody>
				<tr v-for="[name, key, before, minimum, included] in rows" :key="name">
					<th scope="row">
						{{ name }}<span v-if="!minimum"> (offline)</span>
						<small v-if="key">{{ key }}</small>
						<small v-if="compare" class="px-before">Previously {{ before }}</small>
					</th>
					<td v-for="(tier, index) in tiers" :key="tier">
						<span v-if="included && index >= tiers.indexOf(included)" class="px-yes">Yes</span>
						<span v-else-if="minimum && index >= tiers.indexOf(minimum)" class="px-grant">Grant</span>
						<span v-else aria-label="Unavailable">—</span>
					</td>
				</tr>
			</tbody>
		</table>
	</div>
</template>

<style scoped>
.px-matrix label {
	display: flex;
	align-items: center;
	gap: 8px;
	cursor: pointer;
	min-height: 36px;
	width: fit-content;
	font-weight: 500;
}
.px-matrix input {
	appearance: auto;
	accent-color: var(--link);
	width: 16px;
	height: 16px;
}
.px-matrix table {
	display: table;
	width: 100%;
	margin-top: 12px;
}
.px-matrix th, .px-matrix td {
	text-transform: none;
	letter-spacing: 0;
	text-align: center;
	font: 600 15px/1.35 var(--font-sans);
	color: var(--ink-muted);
	padding: 10px 6px;
}
.px-matrix th:first-child {
	text-align: left;
	padding-left: 12px;
}
.px-matrix th[scope="row"] {
	background: var(--surface);
	color: var(--ink);
}
.px-matrix small {
	display: block;
	color: var(--ink-muted);
	font: 400 13px/1.5 var(--font-mono);
}
.px-matrix .px-before {
	font-family: var(--font-sans);
	color: var(--spectrum-orange);
}
.px-yes { color: var(--status-success); }
.px-grant { color: var(--spectrum-cyan); }
@media (max-width: 600px) {
	.px-matrix th, .px-matrix td { font-size: 13px; padding: 8px 3px; }
	.px-matrix th:first-child { padding-left: 6px; overflow-wrap: anywhere; }
	.px-matrix small { font-size: 12px; }
}
</style>
