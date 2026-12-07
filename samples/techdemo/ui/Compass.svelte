<script lang="ts">
  // A brass compass rose (plan §1.11: inline SVG, ADR 0430). `heading` turns the needle, in degrees from north
  // (clockwise, as FreeFlyCamera's yaw); the rose itself stays put. Shapes take their paint from attributes.
  let { size = 120, heading = 0 }: { size?: number; heading?: number } = $props();
  const points = [0, 45, 90, 135, 180, 225, 270, 315];
</script>

<svg class="compass" width={size} height={size} viewBox="-60 -60 120 120">
  <defs>
    <radialGradient id="face" cx="0" cy="0" r="58" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#fff4d6" />
      <stop offset="0.75" stop-color="#e9c983" />
      <stop offset="1" stop-color="#8a5c1e" />
    </radialGradient>
  </defs>
  <circle r="57" fill="url(#face)" stroke="#5b3a10" stroke-width="2" />
  <circle r="47" fill="none" stroke="#7a521a" stroke-width="1" />
  {#each points as p (p)}
    <path d={p % 90 === 0 ? "M0 -44 L6 -6 L0 0 L-6 -6 Z" : "M0 -30 L4 -4 L0 0 L-4 -4 Z"} fill={p % 90 === 0 ? "#3b2a12" : "#9a7232"} transform={`rotate(${p})`} />
  {/each}
  <text x="0" y="-48" text-anchor="middle" font-size="10" font-weight="bold" fill="#3b2a12">N</text>
  <text x="50" y="4" text-anchor="middle" font-size="9" fill="#3b2a12">E</text>
  <text x="0" y="56" text-anchor="middle" font-size="9" fill="#3b2a12">S</text>
  <text x="-50" y="4" text-anchor="middle" font-size="9" fill="#3b2a12">W</text>
  <g transform={`rotate(${heading})`}>
    <path d="M0 -40 L5 0 L0 8 L-5 0 Z" fill="#b8321f" stroke="#4a140c" stroke-width="0.8" />
    <path d="M0 40 L5 0 L0 -8 L-5 0 Z" fill="#e8e2d0" stroke="#4a4436" stroke-width="0.8" />
  </g>
  <circle r="3.5" fill="#5b3a10" />
</svg>

<style>
  .compass {
    raycast-target: false;
  }
</style>
