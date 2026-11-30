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
  'IO', // British Indian Ocean Territory
  'TF', // French Southern Territories
]);

/**
 * Standardized ISO 3166-1 alpha-2 country definitions.
 */
export interface CountryDefinition {
  code: string;
  name: string;
}

const ISO_COUNTRY_CODES = new Set(
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' ')
);
const countryDisplayNames = new Intl.DisplayNames(['en'], { type: 'region' });

/**
 * Standardized non-African ISO 3166-1 alpha-2 countries.
 */
export const NON_AFRICAN_COUNTRIES: CountryDefinition[] = [...ISO_COUNTRY_CODES]
  .filter((code) => !AFRICAN_COUNTRY_CODES.has(code))
  .map((code) => ({ code, name: countryDisplayNames.of(code) ?? code }))
  .sort((a, b) => a.name.localeCompare(b.name, 'en'));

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
  if (!code || code.trim().toLowerCase() === 'all') return null;
  const upper = code.trim().toUpperCase();
  return ISO_COUNTRY_CODES.has(upper) ? countryDisplayNames.of(upper) ?? null : null;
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

const LOCALIZED_DECLARATIONS: Record<string, RegExp> = {
  SA: /(?:مجتمعنا|خادمنا|سيرفرنا|مجموعتنا) (?:مقره(?:ا)?|يقع|تقع) في (?:المملكة العربية السعودية|السعودية)(?![\p{L}])/u,
  FR: /(?:notre communauté|notre serveur|nous sommes) (?:est )?basé(?:e|s|es)? (?:en France|à Paris)\b/iu,
  DE: /(?:unsere (?:Trading[- ]Community|Community|Gruppe)|unser Server) (?:hat (?:ihren|seinen) Sitz in|ist in) Deutschland\b/iu,
  ES: /nuestr[ao] (?:comunidad|servidor) (?:está )?basad[ao] en España\b/iu,
  BR: /noss[ao] (?:comunidade|servidor) (?:é )?(?:sediad[ao]|basead[ao]) no Brasil\b/iu,
  PT: /noss[ao] (?:comunidade|servidor) (?:é )?(?:sediad[ao]|basead[ao]) em Portugal\b/iu,
};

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

    const englishClaims = serverText.match(
      /\b(?:we are|our (?:trading )?(?:community|server|group) is|this (?:community|server|group) is) based in (?:the )?([^.!?;\n]+)/giu
    );
    const declarations = [...ISO_COUNTRY_CODES].flatMap((code) => {
      const name = getCountryName(code);
      if (!name) return [];
      const englishClaim = englishClaims?.find(
        (claim) =>
          claim.trim().toLowerCase().endsWith(` in ${name.toLowerCase()}`) ||
          claim.trim().toLowerCase().endsWith(` in the ${name.toLowerCase()}`)
      );
      const text = englishClaim ?? LOCALIZED_DECLARATIONS[code]?.exec(serverText)?.[0];
      return text ? [{ code, name, text }] : [];
    });
    if (declarations.length === 1) {
      const declaration = declarations[0];
      return {
        countryCode: declaration.code,
        countryName: declaration.name,
        status: 'publicly_self_declared',
        sourceUrl: sources && sources[0]?.sourceUrl ? sources[0].sourceUrl : null,
        supportingEvidence: declaration.text,
        lastVerifiedAt: now,
      };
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
  if (!requestedCountry?.trim() || requestedCountry.trim().toLowerCase() === 'all') {
    return true;
  }

  const target = requestedCountry.trim().toUpperCase();

  // Exclude communities whose country cannot be established
  if (
    !evidence ||
    !evidence.countryCode ||
    (evidence.status !== 'verified' &&
      evidence.status !== 'publicly_self_declared' &&
      evidence.status !== 'self_declared')
  ) {
    return false;
  }

  // Must match requested country code exactly
  return evidence.countryCode.toUpperCase() === target;
}
