import type { BeinScheduleEntry, SportMatch } from '../types.ts';

export const MIN_BEIN_MATCH_SCORE = 200;

export function normalizeArabicDigits(input: string): string {
  if (!input) return '';
  return input
    .replace(/٠/g, '0')
    .replace(/١/g, '1')
    .replace(/٢/g, '2')
    .replace(/٣/g, '3')
    .replace(/٤/g, '4')
    .replace(/٥/g, '5')
    .replace(/٦/g, '6')
    .replace(/٧/g, '7')
    .replace(/٨/g, '8')
    .replace(/٩/g, '9')
    .replace(/۰/g, '0')
    .replace(/۱/g, '1')
    .replace(/۲/g, '2')
    .replace(/۳/g, '3')
    .replace(/۴/g, '4')
    .replace(/۵/g, '5')
    .replace(/۶/g, '6')
    .replace(/۷/g, '7')
    .replace(/۸/g, '8')
    .replace(/۹/g, '9');
}

const CLUB_PREFIX_RE = /^(?:fc|cf|sc|ac|afc|sfc|as|ss|ssc|sv|vfb|vfl|rb|cd|ud|rcd|rc|sd|us|fsv|tsg|nk|fk|sk|bk)\s+/i;
const CLUB_SUFFIX_RE = /\s+(?:fc|cf|sc|ac|afc|sfc|fk|sk|bk)$/i;

export function normalizeTeamName(raw: string): string {
  if (!raw) return '';
  const nfd = raw.normalize('NFD').toLowerCase();
  let out = '';
  for (let i = 0; i < nfd.length; i++) {
    const ch = nfd[i];
    const code = ch.charCodeAt(0);
    if (ch === 'أ' || ch === 'إ' || ch === 'آ' || ch === 'ٱ') out += 'ا';
    else if (ch === 'ى' || ch === 'ی') out += 'ي';
    else if (ch === 'ة') out += 'ه';
    else if (ch === 'ؤ') out += 'و';
    else if (ch === 'ئ') out += 'ي';
    else if (ch === 'ک') out += 'ك';
    else if (ch === 'ı') out += 'i';
    else if (ch === 'ø') out += 'o';
    else if (ch === 'ł') out += 'l';
    else if (ch === 'æ') out += 'ae';
    else if (ch === 'œ') out += 'oe';
    else if (ch === 'ß') out += 'ss';
    else if (ch === 'đ') out += 'd';
    else if (ch === 'ـ') continue;
    else if ((code >= 0x064b && code <= 0x065f) || code === 0x0670) continue;
    else if (code >= 0x0300 && code <= 0x036f) continue;
    else out += ch;
  }
  return out
    .replace(/[^a-z0-9\u00c0-\u024f\u0400-\u04ff\u0621-\u064a\u0660-\u0669\u0671-\u06d5\u06f0-\u06f9\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(CLUB_PREFIX_RE, '')
    .replace(CLUB_SUFFIX_RE, '')
    .trim();
}

export function stripArabicDefiniteArticle(normalized: string): string {
  if (!normalized) return '';
  return normalized
    .split(' ')
    .map((tok) => (tok.length > 3 && tok.startsWith('ال') ? tok.slice(2) : tok))
    .join(' ')
    .trim();
}

const ALIAS_GROUPS: Array<[string, string[]]> = [
  // Premier League
  ['arsenal', ['أرسنال', 'ارسنال', 'arsenal']],
  ['liverpool', ['ليفربول', 'liverpool']],
  ['mancity', ['مانشستر سيتي', 'مان سيتي', 'manchester city', 'man city']],
  ['manutd', ['مانشستر يونايتد', 'مان يونايتد', 'manchester united', 'man utd']],
  ['chelsea', ['تشيلسي', 'تشلسي', 'chelsea']],
  ['tottenham', ['توتنهام', 'توتنهام هوتسبير', 'tottenham', 'spurs', 'tottenham hotspur']],
  ['newcastle', ['نيوكاسل', 'نيوكاسل يونايتد', 'newcastle', 'newcastle united']],
  ['astonvilla', ['أستون فيلا', 'استون فيلا', 'aston villa']],
  ['westham', ['وست هام', 'وست هام يونايتد', 'west ham', 'west ham united']],
  ['brighton', ['برايتون', 'brighton']],
  ['everton', ['إيفرتون', 'ايفرتون', 'everton']],
  ['wolves', ['وولفرهامبتون', 'ولفرهامبتون', 'wolves', 'wolverhampton']],
  ['fulham', ['فولهام', 'fulham']],
  ['brentford', ['برينتفورد', 'brentford']],
  ['crystalpalace', ['كريستال بالاس', 'crystal palace']],
  ['nottingham', ['نوتنغهام فورست', 'نوتينغهام فورست', 'nottingham forest']],
  ['bournemouth', ['بورنموث', 'bournemouth']],
  ['leicester', ['ليستر سيتي', 'ليستر', 'leicester', 'leicester city']],
  // La Liga
  ['realmadrid', ['ريال مدريد', 'real madrid']],
  ['barcelona', ['برشلونة', 'برشلونه', 'برسا', 'barcelona', 'barca']],
  ['atleticomadrid', ['أتلتيكو مدريد', 'اتلتيكو مدريد', 'أتلتيكو', 'atletico madrid', 'atletico']],
  ['sevilla', ['إشبيلية', 'اشبيلية', 'إشبيليه', 'اشبيليه', 'sevilla']],
  ['valencia', ['فالنسيا', 'valencia']],
  ['villarreal', ['فياريال', 'villarreal']],
  ['realsociedad', ['ريال سوسيداد', 'سوسيداد', 'real sociedad']],
  ['athleticbilbao', ['أتلتيك بيلباو', 'اتلتيك بيلباو', 'بيلباو', 'athletic bilbao', 'athletic club']],
  ['realbetis', ['ريال بيتيس', 'بيتيس', 'real betis', 'betis']],
  ['girona', ['جيرونا', 'girona']],
  ['celta', ['سيلتا فيغو', 'سيلتا فيجو', 'سيلتا', 'celta vigo', 'celta']],
  ['mallorca', ['مايوركا', 'ريال مايوركا', 'mallorca']],
  ['osasuna', ['أوساسونا', 'اوساسونا', 'osasuna']],
  ['getafe', ['خيتافي', 'getafe']],
  ['alaves', ['ألافيس', 'الافيس', 'ديبورتيفو ألافيس', 'alaves', 'deportivo alaves']],
  ['elche', ['إلتشي', 'التشي', 'elche']],
  ['rayo', ['رايو فاليكانو', 'رايو فايكانو', 'rayo vallecano']],
  ['espanyol', ['إسبانيول', 'اسبانيول', 'espanyol']],
  ['laspalmas', ['لاس بالماس', 'las palmas']],
  ['leganes', ['ليغانيس', 'ليجانيس', 'leganes']],
  ['valladolid', ['بلد الوليد', 'ريال بلد الوليد', 'valladolid']],
  // Serie A
  ['inter', ['إنتر ميلان', 'انتر ميلان', 'إنتر', 'انتر', 'inter milan', 'inter', 'internazionale']],
  ['acmilan', ['أي سي ميلان', 'اي سي ميلان', 'ميلان', 'ac milan', 'milan']],
  ['juventus', ['يوفنتوس', 'يوفي', 'juventus', 'juve']],
  ['napoli', ['نابولي', 'napoli']],
  ['roma', ['روما', 'إي إس روما', 'اي اس روما', 'roma', 'as roma']],
  ['lazio', ['لاتسيو', 'lazio', 'ss lazio']],
  ['atalanta', ['أتالانتا', 'اتالانتا', 'atalanta']],
  ['fiorentina', ['فيورنتينا', 'fiorentina']],
  ['bologna', ['بولونيا', 'bologna']],
  ['torino', ['تورينو', 'torino']],
  ['udinese', ['أودينيزي', 'اودينيزي', 'udinese']],
  ['como', ['كومو', 'como']],
  ['cagliari', ['كالياري', 'cagliari']],
  ['parma', ['بارما', 'parma']],
  ['monza', ['مونزا', 'monza']],
  ['genoa', ['جنوى', 'جنوة', 'genoa']],
  ['venezia', ['فينيزيا', 'venezia']],
  ['sassuolo', ['ساسولو', 'sassuolo']],
  ['verona', ['هيلاس فيرونا', 'فيرونا', 'verona', 'hellas verona']],
  ['lecce', ['ليتشي', 'lecce']],
  ['empoli', ['إمبولي', 'امبولي', 'empoli']],
  // Bundesliga
  ['bayern', ['بايرن ميونخ', 'بايرن ميونيخ', 'البايرن', 'بايرن', 'bayern', 'bayern munich', 'bayern munchen']],
  ['dortmund', ['بروسيا دورتموند', 'بوروسيا دورتموند', 'دورتموند', 'dortmund', 'borussia dortmund']],
  ['leverkusen', ['باير ليفركوزن', 'ليفركوزن', 'leverkusen', 'bayer leverkusen']],
  ['leipzig', ['لايبزيغ', 'لايبزيج', 'ار بي لايبزيج', 'rb leipzig', 'leipzig']],
  ['stuttgart', ['شتوتغارت', 'شتوتجارت', 'stuttgart', 'vfb stuttgart']],
  ['frankfurt', ['آينتراخت فرانكفورت', 'اينتراخت فرانكفورت', 'فرانكفورت', 'eintracht frankfurt', 'frankfurt']],
  ['wolfsburg', ['فولفسبورغ', 'فولفسبورج', 'wolfsburg']],
  ['freiburg', ['فرايبورغ', 'فرايبورج', 'freiburg']],
  ['gladbach', ['بوروسيا مونشنغلادباخ', 'مونشنغلادباخ', 'مونشنجلادباخ', 'monchengladbach']],
  ['hoffenheim', ['هوفنهايم', 'hoffenheim']],
  ['bremen', ['فيردر بريمن', 'بريمن', 'werder bremen']],
  ['unionberlin', ['يونيون برلين', 'أونيون برلين', 'union berlin']],
  ['mainz', ['ماينز', 'ماينتس', 'mainz', 'mainz 05']],
  ['augsburg', ['أوغسبورغ', 'اوغسبورج', 'augsburg']],
  ['stpauli', ['سانت باولي', 'st pauli']],
  ['hsv', ['هامبورغ', 'هامبورج', 'hamburger sv', 'hsv']],
  ['koln', ['كولن', 'koln', 'fc koln']],
  // Ligue 1
  ['psg', ['باريس سان جيرمان', 'باريس سانجيرمان', 'باريس', 'بي اس جي', 'psg', 'paris saint germain']],
  ['marseille', ['مارسيليا', 'أولمبيك مارسيليا', 'اولمبيك مارسيليا', 'marseille']],
  ['monaco', ['موناكو', 'monaco', 'as monaco']],
  ['lyon', ['ليون', 'أولمبيك ليون', 'اولمبيك ليون', 'lyon', 'olympique lyonnais']],
  ['lille', ['ليل', 'lille', 'losc']],
  ['nice', ['نيس', 'nice']],
  ['rennes', ['رين', 'ستاد رين', 'rennes']],
  ['lens', ['لانس', 'لنس', 'lens', 'rc lens']],
  ['brest', ['ستاد بريست', 'بريست', 'brest']],
  ['strasbourg', ['ستراسبورغ', 'ستراسبورج', 'strasbourg']],
  ['nantes', ['نانت', 'nantes']],
  ['toulouse', ['تولوز', 'toulouse']],
  // Europe & Americas
  ['ajax', ['أياكس', 'اياكس', 'أياكس أمستردام', 'ajax']],
  ['psv', ['أيندهوفن', 'ايندهوفن', 'بي إس في', 'psv', 'psv eindhoven']],
  ['feyenoord', ['فينورد', 'فاينورد', 'feyenoord']],
  ['alkmaar', ['ألكمار', 'الكمار', 'az alkmaar']],
  ['twente', ['تفينتي', 'twente']],
  ['benfica', ['بنفيكا', 'benfica']],
  ['porto', ['بورتو', 'porto', 'fc porto']],
  ['sportingcp', ['سبورتينغ لشبونة', 'سبورتنج لشبونة', 'sporting cp', 'sporting lisbon']],
  ['braga', ['سبورتينغ براغا', 'براغا', 'سبورتنج براجا', 'braga', 'sc braga']],
  ['galatasaray', ['غلطة سراي', 'جالطة سراي', 'جالاطا سراي', 'galatasaray']],
  ['fenerbahce', ['فنربخشة', 'فنربخشه', 'فنار بخشه', 'fenerbahce']],
  ['besiktas', ['بشكتاش', 'بشيكتاش', 'besiktas']],
  ['trabzonspor', ['طرابزون سبور', 'ترابزون سبور', 'trabzonspor']],
  ['basaksehir', ['باشاك شهير', 'إسطنبول باشاك شهير', 'basaksehir']],
  ['celtic', ['سيلتك', 'سلتيك', 'celtic']],
  ['rangers', ['رينجرز', 'جلاسكو رينجرز', 'rangers']],
  ['salzburg', ['ريد بول سالزبورغ', 'سالزبورغ', 'سالزبورج', 'salzburg']],
  ['shakhtar', ['شاختار دونيتسك', 'شاختار', 'shakhtar donetsk']],
  ['dynamokyiv', ['دينامو كييف', 'dynamo kyiv']],
  ['brugge', ['كلوب بروج', 'club brugge']],
  ['anderlecht', ['أندرلخت', 'اندرلخت', 'anderlecht']],
  ['olympiacos', ['أولمبياكوس', 'اولمبياكوس', 'olympiacos']],
  ['paok', ['باوك', 'paok']],
  ['panathinaikos', ['باناثينايكوس', 'panathinaikos']],
  ['crvenazvezda', ['النجم الأحمر', 'النجم الاحمر', 'crvena zvezda', 'red star belgrade']],
  ['dinamozagreb', ['دينامو زغرب', 'dinamo zagreb']],
  ['spartaprague', ['سبارتا براغ', 'sparta prague']],
  ['slaviaprague', ['سلافيا براغ', 'slavia prague']],
  ['youngboys', ['يانغ بويز', 'يونغ بويز', 'young boys']],
  ['copenhagen', ['كوبنهاغن', 'كوبنهاجن', 'copenhagen']],
  ['bodoglimt', ['بودو غليمت', 'بودو جليمت', 'bodo glimt']],
  ['intermiami', ['إنتر ميامي', 'انتر ميامي', 'inter miami']],
  ['flamengo', ['فلامينغو', 'فلامنجو', 'flamengo']],
  ['palmeiras', ['بالميراس', 'palmeiras']],
  ['botafogo', ['بوتافوغو', 'بوتافوجو', 'botafogo']],
  ['riverplate', ['ريفر بليت', 'river plate']],
  ['bocajuniors', ['بوكا جونيورز', 'boca juniors']],
  // MENA / Africa / Asia
  ['alhilal', ['الهلال', 'الهلال السعودي', 'hilal', 'al hilal']],
  ['alnassr', ['النصر', 'النصر السعودي', 'nassr', 'al nassr']],
  ['alittihad', ['الاتحاد', 'الاتحاد السعودي', 'اتحاد جدة', 'ittihad', 'al ittihad']],
  ['alahly', ['الأهلي', 'الاهلي', 'الأهلي المصري', 'اهلي', 'al ahly', 'ahly']],
  ['alahlisa', ['الأهلي السعودي', 'اهلي جدة', 'al ahli saudi']],
  ['zamalek', ['الزمالك', 'zamalek']],
  ['pyramids', ['بيراميدز', 'pyramids']],
  ['esperance', ['الترجي', 'الترجي التونسي', 'ترجي', 'esperance']],
  ['wydad', ['الوداد', 'الوداد الرياضي', 'وداد', 'wydad']],
  ['raja', ['الرجاء', 'الرجاء الرياضي', 'الرجاء البيضاوي', 'رجاء', 'raja']],
  ['rsberkane', ['نهضة بركان', 'بركان', 'rs berkane', 'berkane']],
  ['far', ['الجيش الملكي', 'as far', 'far rabat']],
  ['alsadd', ['السد', 'al sadd']],
  ['alduhail', ['الدحيل', 'al duhail']],
  ['alain', ['العين', 'al ain']],
  ['shababalahli', ['شباب الأهلي', 'shabab al ahli']],
  ['mamelodi', ['صن داونز', 'ماميلودي صن داونز', 'sundowns', 'mamelodi sundowns']],
  ['alshabab', ['الشباب', 'الشباب السعودي', 'al shabab']],
  ['alettifaq', ['الاتفاق', 'al ettifaq']],
  ['alqadsiah', ['القادسية', 'al qadsiah']],
];

const MULTILINGUAL_ALIASES = new Map<string, string>();
for (const [canonical, names] of ALIAS_GROUPS) {
  for (const n of names) {
    const k = stripArabicDefiniteArticle(normalizeTeamName(n));
    if (k) MULTILINGUAL_ALIASES.set(k, canonical);
  }
}

const IGNORED_TOKENS = new Set([
  'fc', 'sc', 'cf', 'afc', 'ac', 'club', 'team', 'de', 'del', 'el', 'al', 'la', 'le',
  'نادي', 'فريق', 'سبورتينغ', 'سبورتنج', 'اتحاد', 'اهلي', 'اهلى', 'مدينه', 'سيتي', 'يونايتد',
  'رياضي', 'رياضية', 'ملكي', 'شباب', 'عربي',
]);

function extractSignificantTokens(normalized: string): string[] {
  return normalized
    .split(/[\s\-_/]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !IGNORED_TOKENS.has(t));
}

export function jaroWinkler(s1: string, s2: string): number {
  if (s1 === s2) return 1.0;
  if (!s1.length || !s2.length) return 0.0;
  const maxDist = Math.max(0, Math.floor(Math.max(s1.length, s2.length) / 2) - 1);
  const m1 = new Array<boolean>(s1.length).fill(false);
  const m2 = new Array<boolean>(s2.length).fill(false);
  let matches = 0;

  for (let i = 0; i < s1.length; i++) {
    const start = Math.max(0, i - maxDist);
    const end = Math.min(i + maxDist + 1, s2.length);
    for (let j = start; j < end; j++) {
      if (m2[j]) continue;
      if (s1[i] === s2[j]) {
        m1[i] = true;
        m2[j] = true;
        matches++;
        break;
      }
    }
  }
  if (matches === 0) return 0.0;

  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < s1.length; i++) {
    if (!m1[i]) continue;
    while (!m2[k]) k++;
    if (s1[i] !== s2[k]) transpositions++;
    k++;
  }
  const jaro =
    (matches / s1.length + matches / s2.length + (matches - transpositions / 2.0) / matches) / 3.0;
  let prefix = 0;
  const maxPrefix = Math.min(4, Math.min(s1.length, s2.length));
  for (let i = 0; i < maxPrefix; i++) {
    if (s1[i] === s2[i]) prefix++;
    else break;
  }
  return jaro + prefix * 0.1 * (1.0 - jaro);
}

export function isSameTeam(nameA: string, nameB: string): boolean {
  if (!nameA || !nameB) return false;
  const normA = normalizeTeamName(nameA);
  const normB = normalizeTeamName(nameB);
  if (normA && normA === normB) return true;

  const noAlA = stripArabicDefiniteArticle(normA);
  const noAlB = stripArabicDefiniteArticle(normB);
  if (noAlA && noAlA === noAlB) return true;

  const aliasA = MULTILINGUAL_ALIASES.get(noAlA) || '';
  const aliasB = MULTILINGUAL_ALIASES.get(noAlB) || '';
  if (aliasA && aliasB && aliasA === aliasB) return true;

  const tokensA = extractSignificantTokens(noAlA);
  const tokensB = extractSignificantTokens(noAlB);
  for (const tA of tokensA) {
    for (const tB of tokensB) {
      if (tA === tB) return true;
      if (tA.length >= 4 && tB.length >= 4) {
        if (tA.includes(tB) || tB.includes(tA)) return true;
        if (jaroWinkler(tA, tB) >= 0.82) return true;
      }
    }
  }
  if (noAlA.length >= 4 && noAlB.length >= 4 && jaroWinkler(noAlA, noAlB) >= 0.82) {
    return true;
  }
  return false;
}

function isTeamInText(teamName: string, text: string): boolean {
  if (!teamName || !text) return false;
  const normTeam = stripArabicDefiniteArticle(normalizeTeamName(teamName));
  if (normTeam.length < 3) return false;
  const normText = stripArabicDefiniteArticle(normalizeTeamName(text));
  if (normText.includes(normTeam)) return true;
  const alias = MULTILINGUAL_ALIASES.get(normTeam);
  if (alias && alias.length >= 4 && normText.includes(alias)) return true;
  return false;
}

export function computeMatchSimilarityScore(
  clicked: Pick<SportMatch, 'homeName' | 'awayName' | 'startEpochMs'>,
  candidate: BeinScheduleEntry
): number {
  const hMatchesH = isSameTeam(clicked.homeName, candidate.homeName);
  const aMatchesA = isSameTeam(clicked.awayName, candidate.awayName);
  const hMatchesA = isSameTeam(clicked.homeName, candidate.awayName);
  const aMatchesH = isSameTeam(clicked.awayName, candidate.homeName);

  if ((hMatchesH && aMatchesA) || (hMatchesA && aMatchesH)) {
    let score = 1000;
    if (clicked.startEpochMs > 0 && candidate.startEpochMs > 0) {
      const diffMin = Math.abs(clicked.startEpochMs - candidate.startEpochMs) / 60_000;
      score -= Math.min(300, Math.floor(diffMin));
    }
    return score;
  }

  if (hMatchesH || aMatchesA || hMatchesA || aMatchesH) {
    if (clicked.startEpochMs > 0 && candidate.startEpochMs > 0) {
      const diffMin = Math.abs(clicked.startEpochMs - candidate.startEpochMs) / 60_000;
      if (diffMin <= 180) {
        return 500 - Math.min(200, Math.floor(diffMin));
      }
    } else {
      return 400;
    }
  }

  const rawTitle = candidate.rawTitle || '';
  if (rawTitle) {
    const titleHome = isTeamInText(clicked.homeName, rawTitle);
    const titleAway = isTeamInText(clicked.awayName, rawTitle);
    if (titleHome && titleAway) return 900;
    if (titleHome || titleAway) {
      if (clicked.startEpochMs > 0 && candidate.startEpochMs > 0) {
        const diffMin = Math.abs(clicked.startEpochMs - candidate.startEpochMs) / 60_000;
        if (diffMin <= 180) return 450 - Math.min(200, Math.floor(diffMin));
      } else {
        return 350;
      }
    }
  }

  return 0;
}

export function findBeinChannelInSchedule(
  match: Pick<SportMatch, 'homeName' | 'awayName' | 'startEpochMs'>,
  schedule: BeinScheduleEntry[]
): number | null {
  if (!schedule.length) return null;
  let bestChannel: number | null = null;
  let bestScore = -1;
  for (const entry of schedule) {
    if (entry.channelNumber < 1 || entry.channelNumber > 9) continue;
    const score = computeMatchSimilarityScore(match, entry);
    if (score > bestScore && score >= MIN_BEIN_MATCH_SCORE) {
      bestScore = score;
      bestChannel = entry.channelNumber;
    }
  }
  return bestChannel;
}
