/** Decorative, deliberately schematic geography; only observed jurisdictions get markers. */
const REGIONS: Record<string, { flag: string; point: [number, number] }> = {
  'United States': { flag: '🇺🇸', point: [68, 68] }, US: { flag: '🇺🇸', point: [68, 68] },
  'United Kingdom': { flag: '🇬🇧', point: [151, 46] }, UK: { flag: '🇬🇧', point: [151, 46] }, GB: { flag: '🇬🇧', point: [151, 46] },
  'European Union': { flag: '🇪🇺', point: [169, 52] }, EU: { flag: '🇪🇺', point: [169, 52] },
  India: { flag: '🇮🇳', point: [221, 89] }, IN: { flag: '🇮🇳', point: [221, 89] },
};
export function RegionFlag({ name }: { name: string }) {
  return <span className="cc-region-flag" aria-hidden="true">{REGIONS[name]?.flag ?? '🌐'}</span>;
}
export function DashboardMap({ regions }: { regions: string[] }) {
  return <svg className="cc-world-map" viewBox="0 0 340 190" role="img" aria-label={'Illustrative world map. Scoped activity: ' + (regions.join(', ') || 'no regional records available')}>
    <g className="cc-map-land" strokeLinejoin="round" strokeWidth="2">
      <path d="M17 40 38 24 66 19 96 28 119 36 102 50 86 53 91 67 76 84 63 86 60 99 47 88 45 72 27 65Z" />
      <path d="m98 13 27-7 13 12-11 18-19-4Z" />
      <path d="m71 99 23 6 16 18-5 20-12 15-7 22-10-13-3-29-11-19Z" />
      <path d="m141 44 10-17 7 4-3 16 10-9 16 5 5 14-17 9-15-8-15 5-6-10Z" />
      <path d="m151 71 24-6 22 13 5 22-17 34-14 13-12-21-6-23-12-14Z" />
      <path d="m184 38 24-13 32-5 27 7 24-3 34 18-9 17-28 5-13 16-17-5-13 13 10 22-14 9-12-17-9-22-17-7-12-13-14 2-12-9Z" />
      <path d="m252 113 14 8 11-1 8 12-16 1-14-8Z" />
      <path d="m274 144 25-8 17 12-4 17-25 4-17-11Z" />
      <path d="m321 169 8-8 3 10-10 10Z m-123-29 5 8-5 13-4-8Z" />
    </g>
    <g>{regions.map((name) => {
      const region = REGIONS[name];
      return region ? <g key={name}><circle className="cc-map-halo" cx={region.point[0]} cy={region.point[1]} r="10" /><circle className="cc-map-pin" cx={region.point[0]} cy={region.point[1]} r="4"><title>{name}: scoped payment activity</title></circle></g> : null;
    })}</g>
  </svg>;
}
