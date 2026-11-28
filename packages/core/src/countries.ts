import { CountryEvidence, CountryEvidenceStatus, DiscoveredInvite } from './types.js';

/**
 * ISO 3166-1 alpha-2 codes for all African sovereign states and territories.
 * In accordance with project requirements, African countries are strictly excluded
 * from the selectable country list.
 */
export const AFRICAN_COUNTRY_CODES = new Set<string>([
  'DZ', // Algeria
  'AO', // Angola
  'BJ', // Benin
  'BW', // Botswana
  'BF', // Burkina Faso
  'BI', // Burundi
  'CV', // Cabo Verde
  'CM', // Cameroon
  'CF', // Central African Republic
  'TD', // Chad
  'KM', // Comoros
  'CG', // Congo
  'CD', // Democratic Republic of the Congo
  'CI', // Côte d'Ivoire
  'DJ', // Djibouti
  'EG', // Egypt
  'GQ', // Equatorial Guinea
  'ER', // Eritrea
  'SZ', // Eswatini
  'ET', // Ethiopia
  'GA', // Gabon
  'GM', // Gambia
  'GH', // Ghana
  'GN', // Guinea
  'GW', // Guinea-Bissau
  'KE', // Kenya
  'LS', // Lesotho
  'LR', // Liberia
  'LY', // Libya
  'MG', // Madagascar
  'MW', // Malawi
  'ML', // Mali
  'MR', // Mauritania
  'MU', // Mauritius
  'MA', // Morocco
  'MZ', // Mozambique
  'NA', // Namibia
  'NE', // Niger
  'NG', // Nigeria
  'RW', // Rwanda
  'ST', // Sao Tome and Principe
  'SN', // Senegal
  'SC', // Seychelles
  'SL', // Sierra Leone
  'SO', // Somalia
  'ZA', // South Africa
  'SS', // South Sudan
  'SD', // Sudan
  'TZ', // Tanzania
  'TG', // Togo
  'TN', // Tunisia
  'UG', // Uganda
  'ZM', // Zambia
  'ZW', // Zimbabwe
  'EH', // Western Sahara
  'RE', // Réunion
  'YT', // Mayotte
  'SH', // Saint Helena
]);

/**
 * Standardized ISO 3166-1 alpha-2 country definitions.
 */
export interface CountryDefinition {
  code: string;
  name: string;
}

/**
 * Standardized non-African ISO 3166-1 alpha-2 countries.
 */
export const NON_AFRICAN_COUNTRIES: CountryDefinition[] = [
  { code: 'US', name: 'United States' },
  { code: 'GB', name: 'United Kingdom' },
  { code: 'CA', name: 'Canada' },
  { code: 'AU', name: 'Australia' },
  { code: 'DE', name: 'Germany' },
  { code: 'FR', name: 'France' },
  { code: 'ES', name: 'Spain' },
  { code: 'BR', name: 'Brazil' },
  { code: 'IT', name: 'Italy' },
  { code: 'JP', name: 'Japan' },
  { code: 'CH', name: 'Switzerland' },
  { code: 'NL', name: 'Netherlands' },
  { code: 'AE', name: 'United Arab Emirates' },
  { code: 'SG', name: 'Singapore' },
  { code: 'MX', name: 'Mexico' },
  { code: 'AR', name: 'Argentina' },
  { code: 'CO', name: 'Colombia' },
  { code: 'CL', name: 'Chile' },
  { code: 'PE', name: 'Peru' },
  { code: 'PT', name: 'Portugal' },
  { code: 'AT', name: 'Austria' },
  { code: 'BE', name: 'Belgium' },
  { code: 'SE', name: 'Sweden' },
  { code: 'NO', name: 'Norway' },
  { code: 'DK', name: 'Denmark' },
  { code: 'FI', name: 'Finland' },
  { code: 'IE', name: 'Ireland' },
  { code: 'NZ', name: 'New Zealand' },
  { code: 'PL', name: 'Poland' },
  { code: 'CZ', name: 'Czech Republic' },
  { code: 'GR', name: 'Greece' },
  { code: 'TR', name: 'Turkey' },
  { code: 'IN', name: 'India' },
  { code: 'KR', name: 'South Korea' },
  { code: 'HK', name: 'Hong Kong' },
  { code: 'TW', name: 'Taiwan' },
  { code: 'MY', name: 'Malaysia' },
  { code: 'ID', name: 'Indonesia' },
  { code: 'TH', name: 'Thailand' },
  { code: 'PH', name: 'Philippines' },
  { code: 'VN', name: 'Vietnam' },
  { code: 'SA', name: 'Saudi Arabia' },
  { code: 'QA', name: 'Qatar' },
  { code: 'KW', name: 'Kuwait' },
  { code: 'BH', name: 'Bahrain' },
  { code: 'OM', name: 'Oman' },
  { code: 'IL', name: 'Israel' },
  { code: 'CY', name: 'Cyprus' },
  { code: 'MT', name: 'Malta' },
  { code: 'LU', name: 'Luxembourg' },
  { code: 'IS', name: 'Iceland' },
  { code: 'EE', name: 'Estonia' },
  { code: 'LV', name: 'Latvia' },
  { code: 'LT', name: 'Lithuania' },
  { code: 'HU', name: 'Hungary' },
  { code: 'RO', name: 'Romania' },
  { code: 'BG', name: 'Bulgaria' },
  { code: 'HR', name: 'Croatia' },
  { code: 'RS', name: 'Serbia' },
  { code: 'SK', name: 'Slovakia' },
  { code: 'SI', name: 'Slovenia' },
  { code: 'UA', name: 'Ukraine' },
  { code: 'UY', name: 'Uruguay' },
  { code: 'PA', name: 'Panama' },
  { code: 'CR', name: 'Costa Rica' },
  { code: 'DO', name: 'Dominican Republic' },
];

/**
 * Returns whether a given ISO country code belongs to Africa.
 */
export function isAfricanCountry(code: string): boolean {
  if (!code) return false;
  return AFRICAN_COUNTRY_CODES.has(code.trim().toUpperCase());
}

/**
 * Returns the selectable list of countries for the discovery interface.
 * Excludes African countries and includes the unrestricted 'all' option.
 */
export function getSelectableCountries(): CountryDefinition[] {
  const filtered = NON_AFRICAN_COUNTRIES.filter(
    (c) => !isAfricanCountry(c.code)
  ).sort((a, b) => a.name.localeCompare(b.name));

  return [{ code: 'all', name: 'All Countries (Unrestricted)' }, ...filtered];
}

/**
 * Resolves an ISO country code to its official name.
 */
export function getCountryName(code: string): string | null {
  if (!code || code === 'all') return null;
  const upper = code.trim().toUpperCase();
  const match = NON_AFRICAN_COUNTRIES.find((c) => c.code === upper);
  if (match) return match.name;

  // Recognized African country names for classification / exclusion
  const africanNames: Record<string, string> = {
    DZ: 'Algeria', AO: 'Angola', BJ: 'Benin', BW: 'Botswana', BF: 'Burkina Faso',
    BI: 'Burundi', CV: 'Cabo Verde', CM: 'Cameroon', CF: 'Central African Republic',
    TD: 'Chad', KM: 'Comoros', CG: 'Congo', CD: 'DR Congo', CI: "Côte d'Ivoire",
    DJ: 'Djibouti', EG: 'Egypt', GQ: 'Equatorial Guinea', ER: 'Eritrea', SZ: 'Eswatini',
    ET: 'Ethiopia', GA: 'Gabon', GM: 'Gambia', GH: 'Ghana', GN: 'Guinea',
    GW: 'Guinea-Bissau', KE: 'Kenya', LS: 'Lesotho', LR: 'Liberia', LY: 'Libya',
    MG: 'Madagascar', MW: 'Malawi', ML: 'Mali', MR: 'Mauritania', MU: 'Mauritius',
    MA: 'Morocco', MZ: 'Mozambique', NA: 'Namibia', NE: 'Niger', NG: 'Nigeria',
    RW: 'Rwanda', ST: 'Sao Tome and Principe', SN: 'Senegal', SC: 'Seychelles',
    SL: 'Sierra Leone', SO: 'Somalia', ZA: 'South Africa', SS: 'South Sudan',
    SD: 'Sudan', TZ: 'Tanzania', TG: 'Togo', TN: 'Tunisia', UG: 'Uganda',
    ZM: 'Zambia', ZW: 'Zimbabwe',
  };
  return africanNames[upper] || null;
}

/**
 * Country top-level domain (ccTLD) mappings representing authoritative public evidence.
 */
interface CCTLDMapping {
  tldRegex: RegExp;
  code: string;
  name: string;
}

const AUTHORITATIVE_CCTLDS: CCTLDMapping[] = [
  { tldRegex: /\.(co\.uk|org\.uk|gov\.uk|uk)$/i, code: 'GB', name: 'United Kingdom' },
  { tldRegex: /\.(es|com\.es)$/i, code: 'ES', name: 'Spain' },
  { tldRegex: /\.(de)$/i, code: 'DE', name: 'Germany' },
  { tldRegex: /\.(fr)$/i, code: 'FR', name: 'France' },
  { tldRegex: /\.(com\.br|br)$/i, code: 'BR', name: 'Brazil' },
  { tldRegex: /\.(com\.au|net\.au|au)$/i, code: 'AU', name: 'Australia' },
  { tldRegex: /\.(ca)$/i, code: 'CA', name: 'Canada' },
  { tldRegex: /\.(ch)$/i, code: 'CH', name: 'Switzerland' },
  { tldRegex: /\.(at)$/i, code: 'AT', name: 'Austria' },
  { tldRegex: /\.(ae)$/i, code: 'AE', name: 'United Arab Emirates' },
  { tldRegex: /\.(sg|com\.sg)$/i, code: 'SG', name: 'Singapore' },
  { tldRegex: /\.(jp|co\.jp)$/i, code: 'JP', name: 'Japan' },
  { tldRegex: /\.(com\.mx|mx)$/i, code: 'MX', name: 'Mexico' },
  { tldRegex: /\.(com\.ar|ar)$/i, code: 'AR', name: 'Argentina' },
  { tldRegex: /\.(it)$/i, code: 'IT', name: 'Italy' },
  { tldRegex: /\.(nl)$/i, code: 'NL', name: 'Netherlands' },
  { tldRegex: /\.(se)$/i, code: 'SE', name: 'Sweden' },
  { tldRegex: /\.(no)$/i, code: 'NO', name: 'Norway' },
  { tldRegex: /\.(co\.nz|nz)$/i, code: 'NZ', name: 'New Zealand' },
  { tldRegex: /\.(ie)$/i, code: 'IE', name: 'Ireland' },
  { tldRegex: /\.(co\.in|in)$/i, code: 'IN', name: 'India' },
  { tldRegex: /\.(pt)$/i, code: 'PT', name: 'Portugal' },
  // African ccTLDs for authoritative classification
  { tldRegex: /\.(za|co\.za)$/i, code: 'ZA', name: 'South Africa' },
  { tldRegex: /\.(ng|com\.ng)$/i, code: 'NG', name: 'Nigeria' },
  { tldRegex: /\.(ke|co\.ke)$/i, code: 'KE', name: 'Kenya' },
  { tldRegex: /\.(eg|com\.eg)$/i, code: 'EG', name: 'Egypt' },
];

/**
 * Explicit public self-declaration patterns found in server descriptions, official profiles, or about sections.
 *
 * IMPORTANT RULES:
 * - Do NOT match on language alone (e.g. speaking Spanish does NOT establish Spain).
 * - Do NOT match on trading currency pairs (e.g. trading GBPUSD does NOT mean UK).
 * - Do NOT match on market session hours (e.g. trading the "London session" or "New York open" does NOT mean UK/US).
 * - Only match explicit statements of regional location, headquarters, or community origin.
 */
interface SelfDeclarationPattern {
  pattern: RegExp;
  code: string;
  name: string;
  description: string;
}

const PUBLIC_SELF_DECLARATION_PATTERNS: SelfDeclarationPattern[] = [
  // United Kingdom
  {
    pattern: /\b(?:based in (?:the )?(?:United Kingdom|UK|London|England|Scotland|Wales)|UK[- ]based (?:trading|forex|crypto|stocks)? (?:community|server|group|desk|hub)|official UK trading community)\b/i,
    code: 'GB',
    name: 'United Kingdom',
    description: 'Explicit UK location declaration in community profile',
  },
  // United States
  {
    pattern: /\b(?:based in (?:the )?(?:United States|USA|U\.S\.A\.|New York|California|Texas|Florida|Chicago)|US[- ]based (?:trading|forex|crypto|stocks)? (?:community|server|group|desk|hub)|official US trading community)\b/i,
    code: 'US',
    name: 'United States',
    description: 'Explicit United States location declaration in community profile',
  },
  // Spain
  {
    pattern: /\b(?:comunidad (?:de trading )?(?:en|de) España|basad[oa]s en (?:España|Madrid|Barcelona)|official Spanish trading community in Spain)\b/i,
    code: 'ES',
    name: 'Spain',
    description: 'Explicit Spain location declaration in community profile',
  },
  // Mexico
  {
    pattern: /\b(?:comunidad (?:de trading )?(?:en|de) México|basad[oa]s en (?:México|CDMX|Guadalajara|Monterrey))\b/i,
    code: 'MX',
    name: 'Mexico',
    description: 'Explicit Mexico location declaration in community profile',
  },
  // Brazil
  {
    pattern: /\b(?:comunidade (?:de trading )?(?:no|do) Brasil|basead[oa]s no Brasil|traders? de São Paulo|traders? do Brasil)\b/i,
    code: 'BR',
    name: 'Brazil',
    description: 'Explicit Brazil location declaration in community profile',
  },
  // Germany
  {
    pattern: /\b(?:Trading[- ]Community aus Deutschland|mit Sitz in Deutschland|basierend in (?:Deutschland|Berlin|Frankfurt|München)|deutsche[rs]? Trading[- ]Server aus Deutschland)\b/i,
    code: 'DE',
    name: 'Germany',
    description: 'Explicit Germany location declaration in community profile',
  },
  // France
  {
    pattern: /\b(?:communauté (?:de trading )?(?:en|de) France|basé[es]? en France|basé[es]? à Paris)\b/i,
    code: 'FR',
    name: 'France',
    description: 'Explicit France location declaration in community profile',
  },
  // Canada
  {
    pattern: /\b(?:Canadian (?:trading|forex|crypto|stocks) (?:community|server|group)|based in (?:Canada|Toronto|Vancouver|Montreal|Calgary)|based in Ontario)\b/i,
    code: 'CA',
    name: 'Canada',
    description: 'Explicit Canada location declaration in community profile',
  },
  // Australia
  {
    pattern: /\b(?:Australian (?:trading|forex|crypto|stocks) (?:community|server|group)|based in (?:Australia|Sydney|Melbourne|Brisbane|Perth)|Aussie trading (?:group|community))\b/i,
    code: 'AU',
    name: 'Australia',
    description: 'Explicit Australia location declaration in community profile',
  },
  // Switzerland
  {
    pattern: /\b(?:Schweizer Trading[- ]Community|based in (?:Switzerland|Zurich|Geneva)|basé en Suisse)\b/i,
    code: 'CH',
    name: 'Switzerland',
    description: 'Explicit Switzerland location declaration in community profile',
  },
  // Singapore
  {
    pattern: /\b(?:Singapore[- ]based (?:trading|forex|crypto) (?:group|community)|based in Singapore)\b/i,
    code: 'SG',
    name: 'Singapore',
    description: 'Explicit Singapore location declaration in community profile',
  },
  // United Arab Emirates
  {
    pattern: /\b(?:based in (?:the )?(?:UAE|United Arab Emirates|Dubai|Abu Dhabi)|Dubai[- ]based (?:trading|forex|crypto) (?:community|group|desk))\b/i,
    code: 'AE',
    name: 'United Arab Emirates',
    description: 'Explicit United Arab Emirates location declaration in community profile',
  },
  // Argentina
  {
    pattern: /\b(?:comunidad (?:de trading )?(?:en|de) Argentina|traders? de Argentina|basad[oa]s en (?:Argentina|Buenos Aires))\b/i,
    code: 'AR',
    name: 'Argentina',
    description: 'Explicit Argentina location declaration in community profile',
  },
  // Colombia
  {
    pattern: /\b(?:comunidad (?:de trading )?(?:en|de) Colombia|basad[oa]s en (?:Colombia|Bogotá|Medellín))\b/i,
    code: 'CO',
    name: 'Colombia',
    description: 'Explicit Colombia location declaration in community profile',
  },
  // Nigeria (African - for evidence detection)
  {
    pattern: /\b(?:Nigerian (?:trading|forex|crypto) (?:community|group)|based in (?:Nigeria|Lagos|Abuja))\b/i,
    code: 'NG',
    name: 'Nigeria',
    description: 'Explicit Nigeria location declaration in community profile',
  },
  // South Africa (African - for evidence detection)
  {
    pattern: /\b(?:South African (?:trading|forex|crypto) (?:community|group)|based in (?:South Africa|Johannesburg|Cape Town))\b/i,
    code: 'ZA',
    name: 'South Africa',
    description: 'Explicit South Africa location declaration in community profile',
  },
];

/**
 * Extracts and classifies structured country evidence for a community.
 *
 * Hierarchy:
 * 1. Verified: Authoritative official regional domain / ccTLD linked directly to the community.
 * 2. Publicly Self-Declared: Explicit public statement of physical/regional location in server profile.
 * 3. Unknown: Inconclusive, generic language, or no authoritative country evidence.
 */
export function detectCountryEvidence(
  serverText: string,
  sources?: DiscoveredInvite[]
): CountryEvidence {
  const now = new Date().toISOString();

  // 1. Check for Authoritative Evidence (ccTLD on official source or website)
  if (sources && sources.length > 0) {
    for (const src of sources) {
      const domain = (src.sourceDomain || '').toLowerCase();
      const url = (src.sourceUrl || '').toLowerCase();

      for (const cc of AUTHORITATIVE_CCTLDS) {
        if (cc.tldRegex.test(domain)) {
          return {
            countryCode: cc.code,
            countryName: cc.name,
            status: 'verified',
            sourceUrl: src.sourceUrl || src.rawUrl,
            supportingEvidence: `Official regional domain (${src.sourceDomain || domain}) verified as community source.`,
            lastVerifiedAt: now,
          };
        }
      }
    }
  }

  // 2. Check for Explicit Public Self-Declarations in server text (name, description, channel)
  if (serverText && serverText.trim()) {
    for (const item of PUBLIC_SELF_DECLARATION_PATTERNS) {
      if (item.pattern.test(serverText)) {
        return {
          countryCode: item.code,
          countryName: item.name,
          status: 'publicly_self_declared',
          sourceUrl: sources && sources[0]?.sourceUrl ? sources[0].sourceUrl : null,
          supportingEvidence: item.description,
          lastVerifiedAt: now,
        };
      }
    }
  }

  // 3. Unknown: No sufficient public evidence to establish country
  return {
    countryCode: null,
    countryName: null,
    status: 'unknown',
    sourceUrl: null,
    supportingEvidence: 'No authoritative public evidence or explicit self-declaration establishes community country.',
    lastVerifiedAt: now,
  };
}

/**
 * Evaluates whether a candidate's country evidence satisfies the requested country filter.
 *
 * Strict Rules:
 * - If requestedCountry is 'all' or omitted: all communities (including unknown) pass.
 * - If a specific country is requested:
 *   - Communities with status 'unknown' are strictly excluded.
 *   - Communities associated with any other country are strictly excluded.
 *   - Only communities with evidence matching the requested country code pass.
 */
export function matchesCountryFilter(
  evidence: CountryEvidence | null | undefined,
  requestedCountry?: string
): boolean {
  if (!requestedCountry || requestedCountry === 'all' || requestedCountry.trim() === '') {
    return true;
  }

  const target = requestedCountry.trim().toUpperCase();

  // Exclude communities whose country cannot be established
  if (!evidence || evidence.status === 'unknown' || !evidence.countryCode) {
    return false;
  }

  // Must match requested country code exactly
  return evidence.countryCode.toUpperCase() === target;
}
