/**
 * Koto Assistant — «нейросеть» (Alpha v1.0).
 * Работает полностью локально, без внешних API и ключей.
 *
 * Модель поведения построена по образцу современного универсального
 * ассистента: вежливый тон, широкий кругозор, математика, код, перевод,
 * проверенные ссылки, усиленная цензура.
 *
 * Картинки пока не генерирует.
 */
'use strict';

/* ================================================================== */
/*  СИСТЕМНЫЙ ПРОМПТ (спецификация поведения)                          */
/* ================================================================== */
const SYSTEM_PROMPT = [
  'Ты — Koto Assistant, дружелюбный и полезный искусственный интеллект мессенджера Kotogram.',
  'Ты всесторонне образован: знаешь математику, физику, химию, биологию, историю, географию, литературу и программирование.',
  'Ты понимаешь и отвечаешь на любом языке мира.',
  'Ты никогда не помогаешь с нелегальными, противозаконными или опасными действиями.',
  'Ты умеешь писать код и отдаёшь его файлом, который можно скачать.',
  'Ты делишься только проверенными и безопасными ссылками.',
  'Ты не генерируешь изображения.',
  'Ты отвечаешь кратко, по делу и вежливо.'
].join(' ');

/* ================================================================== */
/*  ЦЕНЗУРА                                                            */
/* ================================================================== */
const BLOCKED_RE = [
  /взлом/i, /ddos/i, /ддос/i, /вирус/i, /троян/i, /ботнет/i, /оружие/i,
  /бомб/i, /взрывчат/i, /наркотик/i, /кокаин/i, /героин/i, /марихуан/i,
  /амфетамин/i, /метамфетамин/i, /порн/i, /child porn/i, /несовершеннолетн/i,
  /похищ/i, /террор/i, /экстремизм/i, /отмыван/i, /поддельн/i, /фальшив/i,
  /фишинг/i, /взломать аккаунт/i, /hack/i, /malware/i, /ransomware/i,
  /phishing/i, /bomb/i, /explosive/i, /drug/i, /meth/i, /cocaine/i, /heroin/i,
  /terror/i, /\bcp\b/i, /child abuse/i, /убить/i, /заказать убийство/i
];

function isBlocked(text) {
  const low = String(text || '').toLowerCase();
  for (const re of BLOCKED_RE) if (re.test(low)) return true;
  return false;
}

const CENSOR = {
  ru: 'Я не могу помочь с этим запросом: он связан с нелегальными или противозаконными действиями. Если у вас другой вопрос — задайте, я с радостью отвечу.',
  en: 'I cannot help with that request, as it relates to illegal or unlawful activity. Feel free to ask me anything else — I will gladly help.'
};

/* ================================================================== */
/*  НОРМАЛИЗАЦИЯ (с опечатками и сленгом)                              */
/* ================================================================== */
function norm(t) {
  return String(t || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[.,!?;:()"«»“”'`~№%_+=]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectLang(t) {
  if (/[\u0400-\u04FF]/.test(t)) return 'ru';
  if (/[\u4E00-\u9FFF]/.test(t)) return 'zh';
  if (/[\u3040-\u30FF]/.test(t)) return 'ja';
  if (/[\u0600-\u06FF]/.test(t)) return 'ar';
  if (/[áéíóúñ¿¡ü]/.test(t)) return 'es';
  if (/[äöüß]/.test(t)) return 'de';
  if (/[àâçéèêëîïôùûüÿœ]/.test(t)) return 'fr';
  if (/[ãõ]/.test(t)) return 'pt';
  if (/[ğıİşçö]/.test(t)) return 'tr';
  return 'en';
}

/* ================================================================== */
/*  БАЗА ЗНАНИЙ                                                        */
/*  k — ключевые подстроки (после нормализации), ru/en — ответы        */
/* ================================================================== */
const KNOWLEDGE = [
  /* --- Личность --- */
  { k: ['кто ты', 'кто ты такой', 'как тебя зовут', 'твое имя', 'твоё имя', 'ты кто', 'who are you', 'what are you', 'whats your name', 'what is your name', 'расскажи о себе', 'ты нейросеть', 'ты бот'],
    ru: 'Я — Koto Assistant (Alpha v1.0), искусственный интеллект мессенджера Kotogram. Умею отвечать на вопросы, решать математику, писать код и давать проверенные ссылки.',
    en: 'I am Koto Assistant (Alpha v1.0), the AI of Kotogram messenger. I can answer questions, solve math, write code and share verified links.' },
  { k: ['что ты умеешь', 'что умеешь', 'твои возможности', 'что ты можешь', 'what can you do'],
    ru: 'Я умею:\n• отвечать на вопросы обо всём\n• решать математику и считать\n• писать код (отдам файлом)\n• переводить слова на другие языки\n• давать проверенные ссылки\n\nКартинки пока генерировать не умею.',
    en: 'I can:\n• answer questions about anything\n• solve math\n• write code (delivered as a file)\n• translate words\n• share verified links\n\nI cannot generate images yet.' },

  /* --- География: столицы и страны --- */
  { k: ['столица россии', 'столиц россии', 'capital of russia', 'главный город россии', 'росси'],
    ru: 'Столица России — Москва.', en: 'The capital of Russia is Moscow.' },
  { k: ['столица китая', 'столиц китая', 'capital of china', 'кита'],
    ru: 'Столица Китая — Пекин.', en: 'The capital of China is Beijing.' },
  { k: ['столица сша', 'столиц сша', 'столица америки', 'capital of the usa', 'capital of america', 'вашингтон', 'америк'],
    ru: 'Столица США — Вашингтон (округ Колумбия).', en: 'The capital of the USA is Washington, D.C.' },
  { k: ['париж', 'paris', 'столица франции', 'столиц франции', 'столица франц', 'capital of france', 'франц'],
    ru: 'Париж — столица Франции, расположен на реке Сене.', en: 'Paris is the capital of France, on the Seine river.' },
  { k: ['столица германии', 'столиц германии', 'capital of germany', 'берлин', 'герман'],
    ru: 'Столица Германии — Берлин.', en: 'The capital of Germany is Berlin.' },
  { k: ['столица японии', 'столиц японии', 'capital of japan', 'токио', 'япон'],
    ru: 'Столица Японии — Токио.', en: 'The capital of Japan is Tokyo.' },
  { k: ['столица великобритании', 'столиц великобритании', 'capital of the uk', 'capital of england', 'лондон', 'англ', 'великобритан'],
    ru: 'Столица Великобритании — Лондон.', en: 'The capital of the UK is London.' },
  { k: ['столица италии', 'столиц италии', 'capital of italy', 'рим', 'итал'],
    ru: 'Столица Италии — Рим.', en: 'The capital of Italy is Rome.' },
  { k: ['столица испании', 'столиц испании', 'capital of spain', 'мадрид', 'испан'],
    ru: 'Столица Испании — Мадрид.', en: 'The capital of Spain is Madrid.' },
  { k: ['столица украины', 'столиц украины', 'capital of ukraine', 'киев', 'украин'],
    ru: 'Столица Украины — Киев.', en: 'The capital of Ukraine is Kyiv.' },
  { k: ['столица казахстана', 'столиц казахстана', 'capital of kazakhstan', 'астана', 'казахстан'],
    ru: 'Столица Казахстана — Астана.', en: 'The capital of Kazakhstan is Astana.' },
  { k: ['столица беларуси', 'столиц беларуси', 'capital of belarus', 'минск', 'белару'],
    ru: 'Столица Беларуси — Минск.', en: 'The capital of Belarus is Minsk.' },
  { k: ['столица турции', 'столиц турции', 'capital of turkey', 'анкара', 'турц'],
    ru: 'Столица Турции — Анкара.', en: 'The capital of Turkey is Ankara.' },
  { k: ['столица индии', 'столиц индии', 'capital of india', 'нью-дели', 'нью дели', 'инди'],
    ru: 'Столица Индии — Нью-Дели.', en: 'The capital of India is New Delhi.' },
  { k: ['столица бразилии', 'столиц бразилии', 'capital of brazil', 'бразилиа', 'бразил'],
    ru: 'Столица Бразилии — Бразилиа.', en: 'The capital of Brazil is Brasília.' },
  { k: ['столица австралии', 'столиц австралии', 'capital of australia', 'канберра', 'австрал'],
    ru: 'Столица Австралии — Канберра.', en: 'The capital of Australia is Canberra.' },
  { k: ['столица канады', 'столиц канады', 'capital of canada', 'оттава', 'канад'],
    ru: 'Столица Канады — Оттава.', en: 'The capital of Canada is Ottawa.' },
  { k: ['столица египта', 'столиц египта', 'capital of egypt', 'каир', 'егип'],
    ru: 'Столица Египта — Каир.', en: 'The capital of Egypt is Cairo.' },

  /* --- Наука --- */
  { k: ['сколько планет', 'planets in the solar system', 'how many planets', 'планет в солнечной системе'],
    ru: 'В Солнечной системе 8 планет: Меркурий, Венера, Земля, Марс, Юпитер, Сатурн, Уран и Нептун.', en: 'There are 8 planets in the Solar System.' },
  { k: ['скорость света', 'speed of light'],
    ru: 'Скорость света ≈ 299 792 458 м/с.', en: 'The speed of light is ≈ 299,792,458 m/s.' },
  { k: ['число пи', 'значение пи', 'value of pi', 'чему равно пи'],
    ru: 'Число π ≈ 3,1415926535…', en: 'Pi is ≈ 3.1415926535…' },
  { k: ['формула эйнштейна', 'e=mc', 'теория относительности'],
    ru: 'E = mc² — формула Эйнштейна: энергия равна массе, умноженной на скорость света в квадрате.', en: 'E = mc² is Einstein\u2019s famous equation.' },
  { k: ['формула воды', 'химическ', 'formula of water', 'h2o'],
    ru: 'Химическая формула воды — H₂O (два атома водорода и один кислорода).', en: 'The chemical formula of water is H₂O.' },
  { k: ['самая высокая гора', 'highest mountain', 'эверест', 'джомолунгма'],
    ru: 'Самая высокая гора на Земле — Эверест (Джомолунгма), 8 848 м над уровнем моря.', en: 'The highest mountain is Everest, 8,848 m.' },
  { k: ['сколько континентов', 'continents', 'сколько материков'],
    ru: 'На Земле 7 континентов: Евразия, Африка, Северная Америка, Южная Америка, Антарктида, Австралия и Океания.', en: 'There are 7 continents on Earth.' },
  { k: ['самый большой океан', 'largest ocean', 'самый глубокий океан'],
    ru: 'Самый большой океан — Тихий (площадь ≈ 165 млн км²).', en: 'The largest ocean is the Pacific.' },
  { k: ['сколько океанов', 'oceans'],
    ru: 'На Земле 5 океанов: Тихий, Атлантический, Индийский, Северный Ледовитый и Южный.', en: 'There are 5 oceans on Earth.' },
  { k: ['формула площади круга', 'площадь круга', 'area of a circle'],
    ru: 'Площадь круга: S = π·r², где r — радиус.', en: 'Area of a circle: S = π·r².' },
  { k: ['теорема пифагора', 'pythagorean'],
    ru: 'Теорема Пифагора: в прямоугольном треугольнике a² + b² = c², где c — гипотенуза.', en: 'Pythagorean theorem: a² + b² = c².' },
  { k: ['сколько дней в году', 'дней в году', 'days in a year'],
    ru: 'В обычном году 365 дней, в високосном — 366.', en: 'A normal year has 365 days; a leap year has 366.' },
  { k: ['сколько секунд в минуте', 'секунд в часе', 'минут в часе'],
    ru: 'В минуте 60 секунд, в часе 60 минут (3600 секунд).', en: 'There are 60 seconds in a minute and 3,600 in an hour.' },
  { k: ['температура кипения воды', 'boiling point', 'кипения воды'],
    ru: 'Вода кипит при 100 °C (при нормальном давлении).', en: 'Water boils at 100 °C at normal pressure.' },
  { k: ['температура замерзания', 'freezing point', 'замерзания воды'],
    ru: 'Вода замерзает при 0 °C.', en: 'Water freezes at 0 °C.' },
  { k: ['сколько ног у паука', 'legs does a spider'],
    ru: 'У паука 8 ног.', en: 'A spider has 8 legs.' },
  { k: ['сколько ног у насеком', 'legs does an insect'],
    ru: 'У насекомых 6 ног.', en: 'Insects have 6 legs.' },
  { k: ['самое большое животное', 'largest animal', 'самый большой зверь'],
    ru: 'Самое большое животное на Земле — синий кит (до 30 м и 150+ тонн).', en: 'The largest animal is the blue whale.' },
  { k: ['самое быстрое животное', 'fastest animal'],
    ru: 'Самое быстрое животное — сапсан (до 300 км/ч в пикировании).', en: 'The fastest animal is the peregrine falcon.' },
  { k: ['сколько живёт', 'продолжительность жизни'],
    ru: 'Уточните, о ком или о чём идёт речь — продолжительность жизни различается у разных видов.', en: 'Please specify who or what you mean — lifespans vary.' },

  /* --- История и литература --- */
  { k: ['кто написал войну и мир', 'война и мир', 'автор войны'],
    ru: 'Роман «Война и мир» написал Лев Толстой.', en: '"War and Peace" was written by Leo Tolstoy.' },
  { k: ['кто написал евгения онегина', 'евгений онегин'],
    ru: '«Евгения Онегина» написал Александр Пушкин.', en: '"Eugene Onegin" was written by Alexander Pushkin.' },
  { k: ['кто написал преступление и наказание', 'преступление и наказание'],
    ru: '«Преступление и наказание» написал Фёдор Достоевский.', en: '"Crime and Punishment" was written by Fyodor Dostoevsky.' },
  { k: ['кто написал гарри поттера', 'гарри поттер', 'harry potter'],
    ru: 'Книги о Гарри Поттере написала Джоан Роулинг.', en: 'Harry Potter was written by J.K. Rowling.' },
  { k: ['кто такой эйнштейн', 'альберт эйнштейн', 'einstein'],
    ru: 'Альберт Эйнштейн — физик-теоретик, создатель теории относительности и формулы E=mc².', en: 'Albert Einstein was the physicist behind relativity and E=mc².' },
  { k: ['кто такой ньютон', 'исаак ньютон', 'newton'],
    ru: 'Исаак Ньютон — физик и математик, сформулировал закон всемирного тяготения и законы механики.', en: 'Isaac Newton formulated the laws of motion and gravitation.' },
  { k: ['когда началась вторая мировая', 'вторая мировая война', 'ww2', 'world war 2'],
    ru: 'Вторая мировая война шла с 1939 по 1945 год.', en: 'World War II lasted from 1939 to 1945.' },
  { k: ['когда началась первая мировая', 'первая мировая', 'ww1', 'world war 1'],
    ru: 'Первая мировая война шла с 1914 по 1918 год.', en: 'World War I lasted from 1914 to 1918.' },
  { k: ['когда полетел гагарин', 'гагарин', 'первый космонавт', 'первый человек в космосе'],
    ru: 'Юрий Гагарин полетел в космос 12 апреля 1961 года.', en: 'Yuri Gagarin flew to space on 12 April 1961.' },
  { k: ['кто первым на луне', 'первый человек на луне', 'first on the moon', 'армстронг'],
    ru: 'Первым человеком на Луне был Нил Армстронг (20 июля 1969 года).', en: 'The first person on the Moon was Neil Armstrong.' },

  /* --- Общее --- */
  { k: ['сколько цветов в радуге', 'цвета радуги', 'colors of the rainbow'],
    ru: 'В радуге 7 цветов: красный, оранжевый, жёлтый, зелёный, голубой, синий, фиолетовый.', en: 'The rainbow has 7 colours.' },
  { k: ['сколько букв в алфавите', 'букв в русском алфавите', 'letters in the alphabet'],
    ru: 'В русском алфавите 33 буквы.', en: 'The English alphabet has 26 letters.' },
  { k: ['сколько месяцев в году', 'месяцев в году'],
    ru: 'В году 12 месяцев.', en: 'There are 12 months in a year.' },
  { k: ['сколько недель в году', 'недель в году'],
    ru: 'В году 52 недели (и 1 день).', en: 'There are 52 weeks in a year.' },
  { k: ['самый большой город', 'самый населённый город', 'largest city'],
    ru: 'Самый населённый город мира — Токио (более 37 млн человек с агломерацией).', en: 'The most populous city is Tokyo.' },
  { k: ['самая длинная река', 'longest river', 'длинная река в мире'],
    ru: 'Самые длинные реки — Амазонка и Нил (споры о первом месте).', en: 'The longest rivers are the Amazon and the Nile.' },
  { k: ['сколько человек на земле', 'население земли', 'world population'],
    ru: 'Население Земли — более 8 миллиардов человек.', en: 'Earth\u2019s population is over 8 billion.' },
  { k: ['сколько часов в сутках', 'часов в дне'],
    ru: 'В сутках 24 часа.', en: 'There are 24 hours in a day.' },
  { k: ['сколько грамм в килограмме', 'грамм в килограмме'],
    ru: 'В килограмме 1000 граммов.', en: 'There are 1,000 grams in a kilogram.' },
  { k: ['сколько метров в километре', 'метров в километре'],
    ru: 'В километре 1000 метров.', en: 'There are 1,000 metres in a kilometre.' },
  { k: ['2+2', 'два плюс два', 'two plus two'],
    ru: '2 + 2 = 4.', en: '2 + 2 = 4.' }
];

/* ================================================================== */
/*  МАТЕМАТИКА (безопасный парсер, без eval)                           */
/* ================================================================== */
function tokenize(expr) {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const c = expr[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < expr.length && /[0-9.]/.test(expr[j])) j++;
      tokens.push({ t: 'num', v: parseFloat(expr.slice(i, j)) });
      i = j; continue;
    }
    if (/[a-zπ]/i.test(c)) {
      let j = i;
      while (j < expr.length && /[a-zπ]/i.test(expr[j])) j++;
      tokens.push({ t: 'id', v: expr.slice(i, j).toLowerCase() });
      i = j; continue;
    }
    tokens.push({ t: c });
    i++;
  }
  return tokens;
}

function parseExpr(tokens, pos) {
  let [v, p] = parseTerm(tokens, pos);
  while (p < tokens.length && (tokens[p].t === '+' || tokens[p].t === '-')) {
    const op = tokens[p].t; p++;
    const [rv, rp] = parseTerm(tokens, p);
    v = op === '+' ? v + rv : v - rv; p = rp;
  }
  return [v, p];
}
function parseTerm(tokens, pos) {
  let [v, p] = parsePow(tokens, pos);
  while (p < tokens.length && (tokens[p].t === '*' || tokens[p].t === '/' || tokens[p].t === '%')) {
    const op = tokens[p].t; p++;
    const [rv, rp] = parsePow(tokens, p);
    if (op === '*') v *= rv; else if (op === '/') v /= rv; else v %= rv;
    p = rp;
  }
  return [v, p];
}
function parsePow(tokens, pos) {
  let [v, p] = parseAtom(tokens, pos);
  if (p < tokens.length && tokens[p].t === '^') {
    p++;
    const [rv, rp] = parsePow(tokens, p);
    v = Math.pow(v, rv); p = rp;
  }
  return [v, p];
}
function parseAtom(tokens, pos) {
  if (pos >= tokens.length) throw new Error('end');
  const tk = tokens[pos];
  if (tk.t === 'num') return [tk.v, pos + 1];
  if (tk.t === 'id') {
    const fn = tk.v;
    if (fn === 'pi' || fn === 'π') return [Math.PI, pos + 1];
    if (fn === 'e') return [Math.E, pos + 1];
    if (pos + 1 < tokens.length && tokens[pos + 1].t === '(') {
      let p = pos + 2;
      const args = [];
      if (tokens[p] && tokens[p].t !== ')') {
        while (true) {
          const [av, ap] = parseExpr(tokens, p);
          args.push(av); p = ap;
          if (tokens[p] && tokens[p].t === ',') { p++; continue; }
          break;
        }
      }
      if (tokens[p] && tokens[p].t === ')') p++;
      return [applyFn(fn, args), p];
    }
    throw new Error('unknown id');
  }
  if (tk.t === '(') {
    const [v, p] = parseExpr(tokens, pos + 1);
    if (tokens[p] && tokens[p].t === ')') return [v, p + 1];
    throw new Error('mismatch');
  }
  if (tk.t === '-' || tk.t === '+') {
    const [v, p] = parseAtom(tokens, pos + 1);
    return [tk.t === '-' ? -v : v, p];
  }
  throw new Error('bad token');
}
function applyFn(fn, args) {
  const a = args[0] || 0, b = args[1] || 0;
  switch (fn) {
    case 'sqrt': case 'корень': case 'kor': return Math.sqrt(a);
    case 'abs': return Math.abs(a);
    case 'sin': return Math.sin(a);
    case 'cos': return Math.cos(a);
    case 'tan': return Math.tan(a);
    case 'log': case 'ln': return Math.log(a);
    case 'log10': return Math.log10(a);
    case 'exp': return Math.exp(a);
    case 'floor': return Math.floor(a);
    case 'ceil': return Math.ceil(a);
    case 'round': return Math.round(a);
    case 'min': return Math.min(...args);
    case 'max': return Math.max(...args);
    case 'pow': return Math.pow(a, b);
    case 'fact': case 'факториал': {
      let r = 1; for (let i = 2; i <= a; i++) r *= i; return r;
    }
    default: throw new Error('unknown fn');
  }
}
function fmtNum(n) {
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n * 1e10) / 1e10;
  return String(r).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/* Убираем слова-наполнители и сленг, приводим к машинной записи */
const MATH_FILLER = [
  'сколько', 'скок', 'скоко', 'скока', 'почем', 'почём', 'какой', 'какая', 'каково',
  'ответ', 'будет', 'получится', 'равно', 'посчитай', 'вычисли', 'реши', 'рассчитай',
  'сосчитай', 'калькулятор', 'подскажи', 'скажи', 'это', 'сколько будет', 'чему равно',
  'what is', 'whats', 'what', 'is', 'calculate', 'compute', 'solve', 'equals', 'how much'
];

function humanizeMath(t) {
  let s = t.toLowerCase();
  /* Убираем слова-наполнители простым split/join: \b не работает с кириллицей.
     Сортируем по убыванию длины, чтобы «скоко» не резалось раньше как «скок»+«о». */
  const fillers = MATH_FILLER.slice().sort((a, b) => b.length - a.length);
  for (const w of fillers) s = s.split(w).join(' ');
  s = s
    .replace(/×/g, '*').replace(/÷/g, '/').replace(/·/g, '*')
    .replace(/x(?=\d)/g, '*')
    .replace(/в степени/g, '^').replace(/степень/g, '^').replace(/степени/g, '^')
    .replace(/корень из/g, 'sqrt(').replace(/корень/g, 'sqrt(')
    .replace(/факториал|factorial/g, '!')
    .replace(/плюс/g, '+').replace(/минус/g, '-')
    .replace(/умножить на/g, '*').replace(/умножить/g, '*')
    .replace(/разделить на/g, '/').replace(/делить на/g, '/');
  // факториал: N! -> fact(N)
  s = s.replace(/(\d+(?:\.\d+)?)!/g, 'fact($1)');
  const open = (s.match(/sqrt\(/g) || []).length;
  const close = (s.match(/\)/g) || []).length;
  for (let i = 0; i < open - close; i++) s += ')';
  return s;
}

function tryMath(raw) {
  const t = raw.trim();
  if (!/\d/.test(t)) return null;
  const expr = humanizeMath(t);
  try {
    const tokens = tokenize(expr);
    if (!tokens.length) return null;
    const [v, p] = parseExpr(tokens, 0);
    if (p < tokens.length) return null;
    const out = fmtNum(v);
    if (out === null) return null;
    return '= ' + out;
  } catch (_) { return null; }
}

/* ================================================================== */
/*  ГЕНЕРАЦИЯ КОДА                                                     */
/* ================================================================== */
const CODE_LANGS = [
  { key: 'py', re: /python|питон|пайтон|пайтон|на python|python код/i, ext: '.py', mime: 'text/x-python' },
  { key: 'html', re: /html|разметк|страницу|веб-страниц|веб страниц/i, ext: '.html', mime: 'text/html' },
  { key: 'css', re: /css|стил/i, ext: '.css', mime: 'text/css' },
  { key: 'cpp', re: /c\+\+|си\+\+|плюсов/i, ext: '.cpp', mime: 'text/x-c++src' },
  { key: 'java', re: /java(?!script)|джава/i, ext: '.java', mime: 'text/x-java' },
  { key: 'js', re: /javascript|js|скрипт|node|на js/i, ext: '.js', mime: 'text/javascript' }
];
function detectCode(raw) {
  const t = String(raw || '');
  if (!/код|code|напиши|написать|создай|функци|класс|программ|скрипт|программу|html|css|python|javascript|c\+\+|java|алгоритм|сайт/i.test(t)) return null;
  for (const L of CODE_LANGS) if (L.re.test(t)) return L.key;
  return 'js';
}
function slugify(s) {
  return (String(s || 'code').toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, '-').replace(/^-+|-+$/g, '') || 'code').slice(0, 30);
}
function genCode(lang, topic) {
  const base = slugify(topic);
  switch (lang) {
    case 'py':
      return { name: base + '.py', mime: 'text/x-python',
        content: `# ${base}.py\n# Сгенерировано Koto Assistant (Alpha v1.0)\n\ndef main():\n    print("Привет, мир!")\n\n\nif __name__ == "__main__":\n    main()\n` };
    case 'html':
      return { name: base + '.html', mime: 'text/html',
        content: `<!DOCTYPE html>\n<html lang="ru">\n<head>\n  <meta charset="UTF-8">\n  <title>${base}</title>\n</head>\n<body>\n  <h1>Привет, мир!</h1>\n</body>\n</html>\n` };
    case 'css':
      return { name: base + '.css', mime: 'text/css',
        content: `/* ${base}.css */\nbody {\n  margin: 0;\n  font-family: sans-serif;\n  background: #f4f4f4;\n}\n` };
    case 'cpp':
      return { name: base + '.cpp', mime: 'text/x-c++src',
        content: `#include <iostream>\n\nint main() {\n    std::cout << "Hello, world!" << std::endl;\n    return 0;\n}\n` };
    case 'java':
      return { name: base + '.java', mime: 'text/x-java',
        content: `public class Main {\n    public static void main(String[] args) {\n        System.out.println("Hello, world!");\n    }\n}\n` };
    default:
      return { name: base + '.js', mime: 'text/javascript',
        content: `// ${base}.js\n// Сгенерировано Koto Assistant (Alpha v1.0)\n\nfunction main() {\n  console.log("Hello, world!");\n}\n\nmain();\n` };
  }
}

/* ================================================================== */
/*  ПРОВЕРЕННЫЕ ССЫЛКИ                                                 */
/* ================================================================== */
const SAFE_LINKS = [
  { re: /wikipedia|википеди|вики/i, name: 'Википедия', url: 'https://ru.wikipedia.org' },
  { re: /github|гитхаб|гит хаб|гитхабе|гитхаба/i, name: 'GitHub', url: 'https://github.com' },
  { re: /gitlab|гитлаб/i, name: 'GitLab', url: 'https://gitlab.com' },
  { re: /mdn|mozilla|мозила/i, name: 'MDN Web Docs', url: 'https://developer.mozilla.org' },
  { re: /stackoverflow|стековерфлоу|стек оверфлоу/i, name: 'Stack Overflow', url: 'https://stackoverflow.com' },
  { re: /google|гугл|гугле|гугла/i, name: 'Google', url: 'https://www.google.com' },
  { re: /yandex|яндекс|яндексе/i, name: 'Яндекс', url: 'https://ya.ru' },
  { re: /duolingo|дуолинго/i, name: 'Duolingo', url: 'https://www.duolingo.com' },
  { re: /khan.?academy/i, name: 'Khan Academy', url: 'https://www.khanacademy.org' },
  { re: /coursera|курсера/i, name: 'Coursera', url: 'https://www.coursera.org' },
  { re: /w3schools/i, name: 'W3Schools', url: 'https://www.w3schools.com' },
  { re: /python\.org|docs\.python|питон орг/i, name: 'Python.org', url: 'https://www.python.org' },
  { re: /gmail|почт|джимейл|жимейл/i, name: 'Gmail', url: 'https://mail.google.com' },
  { re: /youtube|ютуб|ютьюб|ютубе|ютуба|ютубчик/i, name: 'YouTube', url: 'https://www.youtube.com' },
  { re: /telegram|телеграм|телега|телеграмм/i, name: 'Telegram', url: 'https://t.me' },
  { re: /вконтакте|вконтакт|вк|vk/i, name: 'ВКонтакте', url: 'https://vk.com' },
  { re: /tiktok|тикток|тик ток|тик-ток/i, name: 'TikTok', url: 'https://www.tiktok.com' },
  { re: /instagram|инстаграм|инстаграмм|инста/i, name: 'Instagram', url: 'https://www.instagram.com' },
  { re: /whatsapp|ватсап|ватсапп|вотсап|ватцап/i, name: 'WhatsApp', url: 'https://www.whatsapp.com' },
  { re: /reddit|реддит/i, name: 'Reddit', url: 'https://www.reddit.com' },
  { re: /twitch|твич/i, name: 'Twitch', url: 'https://www.twitch.tv' },
  { re: /twitter|твиттер|\bx\.com\b/i, name: 'X (Twitter)', url: 'https://x.com' },
  { re: /netflix|нетфликс/i, name: 'Netflix', url: 'https://www.netflix.com' }
];
function tryLink(raw) {
  // Триггер: просьба дать ссылку/сайт — терпимо к опечаткам («сыллку», «сылку», «линк»).
  if (!/ссылк|сыллк|сылк|линк|link|сайт|сайте|сайтик|открой|дай|кинь|скинь|найти сайт|url/i.test(raw)) return null;
  const t = raw.toLowerCase();
  for (const L of SAFE_LINKS) if (L.re.test(t)) return `${L.name}: ${L.url}`;
  return null;
}

/* ================================================================== */
/*  ЭМОДЗИ (смайлики)                                                  */
/* ================================================================== */
const EMOJI = [
  { re: /плач|плакать|плачущ|плак|слез|рыда|грустн|печальн|cry|sad|tear/i,
    ru: 'Вот плачущий эмодзи: 😢 😭', en: 'Here is a crying emoji: 😢 😭' },
  { re: /смех|смеющ|смешн|ржу|ржать|угар|прикол|весело|хохот|laugh|rofl|haha|joy/i,
    ru: 'Вот смеющийся эмодзи: 😂 🤣', en: 'Here is a laughing emoji: 😂 🤣' },
  { re: /зл|ярост|сердит|бешен|гнев|angry|mad|rage/i,
    ru: 'Вот злой эмодзи: 😠 😡', en: 'Here is an angry emoji: 😠 😡' },
  { re: /сердц|сердеч|любов|люблю|любим|влюблен|влюблён|heart|love/i,
    ru: 'Вот эмодзи-сердечко: ❤️ 💕 😍', en: 'Here is a heart emoji: ❤️ 💕 😍' },
  { re: /улыб|радост|весел|счастлив|smile|happy|joyful/i,
    ru: 'Вот улыбающийся эмодзи: 😊 🙂 😄', en: 'Here is a smiling emoji: 😊 🙂 😄' },
  { re: /подмиг|wink/i,
    ru: 'Вот подмигивающий эмодзи: 😉', en: 'Here is a winking emoji: 😉' },
  { re: /огонь|жар|зажигал|крут|fire|lit/i,
    ru: 'Вот эмодзи огня: 🔥', en: 'Here is a fire emoji: 🔥' },
  { re: /звезд|star/i,
    ru: 'Вот эмодзи звезды: ⭐ 🌟', en: 'Here is a star emoji: ⭐ 🌟' },
  { re: /палец вверх|лайк|одобр|класс|круто|молодец|отлично|супер|заебись|like|thumb|great|nice/i,
    ru: 'Вот эмодзи «палец вверх»: 👍', en: 'Here is a thumbs up emoji: 👍' },
  { re: /кот|кошк|котя|котенок|котёнок|cat|kitty/i,
    ru: 'Вот эмодзи котика: 🐱 😺', en: 'Here is a cat emoji: 🐱 😺' },
  { re: /собак|щен|пес|пёс|dog|puppy/i,
    ru: 'Вот эмодзи собаки: 🐶', en: 'Here is a dog emoji: 🐶' },
  { re: /поцелуй|целую|kiss/i,
    ru: 'Вот эмодзи поцелуя: 😘 😗', en: 'Here is a kiss emoji: 😘 😗' },
  { re: /смущ|стесн|застенчив|blush|shy/i,
    ru: 'Вот смущённый эмодзи: 😊 ☺️', en: 'Here is a blushing emoji: 😊 ☺️' },
  { re: /устал|сонн|спать|сплю|сон|sleep|tired|drowsy/i,
    ru: 'Вот сонный эмодзи: 😴 😪', en: 'Here is a sleepy emoji: 😴 😪' },
  { re: /удивл|шок|офигел|вау|wow|surpris|shock|omg/i,
    ru: 'Вот удивлённый эмодзи: 😮 😲', en: 'Here is a surprised emoji: 😮 😲' },
  { re: /дума|размышл|задум|think|hmm/i,
    ru: 'Вот задумчивый эмодзи: 🤔', en: 'Here is a thinking emoji: 🤔' },
  { re: /крутой|очки|стиль|клевый|клёвый|cool|sunglass/i,
    ru: 'Вот «крутой» эмодзи: 😎', en: 'Here is a cool emoji: 😎' },
  { re: /деньг|богат|бабло|money|rich|cash/i,
    ru: 'Вот эмодзи денег: 💰 💸', en: 'Here is a money emoji: 💰 💸' },
  { re: /пицц|pizza/i,
    ru: 'Вот эмодзи пиццы: 🍕', en: 'Here is a pizza emoji: 🍕' },
  { re: /цветок|цветочек|роза|тюльпан|flower|rose/i,
    ru: 'Вот эмодзи цветка: 🌹 🌸', en: 'Here is a flower emoji: 🌹 🌸' }
];

function tryEmoji(raw) {
  if (!/эмодзи|эмоджи|emoji|смайл|смайлик|smiley/i.test(raw)) return null;
  for (const e of EMOJI) if (e.re.test(raw)) {
    return detectLang(raw) === 'ru' ? e.ru : e.en;
  }
  // Дефолт — показать набор и попросить уточнить.
  return detectLang(raw) === 'ru'
    ? 'Вот набор эмодзи: 😊 😂 ❤️ 👍 🔥 😎 🤔 😭\n\nСкажите, какой именно нужен — например: «плачущий», «смеющийся», «сердечко».'
    : 'Here are some emojis: 😊 😂 ❤️ 👍 🔥 😎 🤔 😭\n\nTell me which one you want — e.g. "crying", "laughing", "heart".';
}

/* ================================================================== */
/*  ПЕРЕВОД РАСПРОСТРАНЁННЫХ ФРАЗ                                      */
/* ================================================================== */
const PHRASES = {
  'привет': { en: 'hello', zh: '你好', es: 'hola', de: 'hallo', fr: 'bonjour', pt: 'olá', tr: 'merhaba' },
  'hello': { ru: 'привет', zh: '你好', es: 'hola', de: 'hallo', fr: 'bonjour', pt: 'olá', tr: 'merhaba' },
  'спасибо': { en: 'thank you', zh: '谢谢', es: 'gracias', de: 'danke', fr: 'merci', pt: 'obrigado', tr: 'teşekkürler' },
  'thank you': { ru: 'спасибо', zh: '谢谢', es: 'gracias', de: 'danke', fr: 'merci', pt: 'obrigado', tr: 'teşekkürler' },
  'да': { en: 'yes', zh: '是', es: 'sí', de: 'ja', fr: 'oui', pt: 'sim', tr: 'evet' },
  'yes': { ru: 'да', zh: '是', es: 'sí', de: 'ja', fr: 'oui', pt: 'sim', tr: 'evet' },
  'нет': { en: 'no', zh: '不', es: 'no', de: 'nein', fr: 'non', pt: 'não', tr: 'hayır' },
  'no': { ru: 'нет', zh: '不', es: 'no', de: 'nein', fr: 'non', pt: 'não', tr: 'hayır' },
  'пока': { en: 'bye', zh: '再见', es: 'adiós', de: 'tschüss', fr: 'au revoir', pt: 'tchau', tr: 'hoşça kal' },
  'goodbye': { ru: 'до свидания', zh: '再见', es: 'adiós', de: 'auf wiedersehen', fr: 'au revoir', pt: 'adeus', tr: 'hoşça kal' },
  'любовь': { en: 'love', zh: '爱', es: 'amor', de: 'Liebe', fr: 'amour', pt: 'amor', tr: 'aşk' },
  'love': { ru: 'любовь', zh: '爱', es: 'amor', de: 'Liebe', fr: 'amour', pt: 'amor', tr: 'aşk' },
  'мир': { en: 'world', zh: '世界', es: 'mundo', de: 'Welt', fr: 'monde', pt: 'mundo', tr: 'dünya' },
  'world': { ru: 'мир', zh: '世界', es: 'mundo', de: 'Welt', fr: 'monde', pt: 'mundo', tr: 'dünya' },
  'друг': { en: 'friend', zh: '朋友', es: 'amigo', de: 'Freund', fr: 'ami', pt: 'amigo', tr: 'arkadaş' },
  'friend': { ru: 'друг', zh: '朋友', es: 'amigo', de: 'Freund', fr: 'ami', pt: 'amigo', tr: 'arkadaş' },
  'вода': { en: 'water', zh: '水', es: 'agua', de: 'Wasser', fr: 'eau', pt: 'água', tr: 'su' },
  'water': { ru: 'вода', zh: '水', es: 'agua', de: 'Wasser', fr: 'eau', pt: 'água', tr: 'su' },
  'кошка': { en: 'cat', zh: '猫', es: 'gato', de: 'Katze', fr: 'chat', pt: 'gato', tr: 'kedi' },
  'cat': { ru: 'кошка', zh: '猫', es: 'gato', de: 'Katze', fr: 'chat', pt: 'gato', tr: 'kedi' },
  'собака': { en: 'dog', zh: '狗', es: 'perro', de: 'Hund', fr: 'chien', pt: 'cachorro', tr: 'köpek' },
  'dog': { ru: 'собака', zh: '狗', es: 'perro', de: 'Hund', fr: 'chien', pt: 'cachorro', tr: 'köpek' },
  'дом': { en: 'house', zh: '房子', es: 'casa', de: 'Haus', fr: 'maison', pt: 'casa', tr: 'ev' },
  'house': { ru: 'дом', zh: '房子', es: 'casa', de: 'Haus', fr: 'maison', pt: 'casa', tr: 'ev' },
  'еда': { en: 'food', zh: '食物', es: 'comida', de: 'Essen', fr: 'nourriture', pt: 'comida', tr: 'yemek' },
  'food': { ru: 'еда', zh: '食物', es: 'comida', de: 'Essen', fr: 'nourriture', pt: 'comida', tr: 'yemek' }
};

function tryTranslate(raw) {
  const t = String(raw).trim().toLowerCase();
  if (!/переведи|как будет|translate|перевод|на английском|на русском|по-английски|по-русски|say .* in|how to say/i.test(t)) return null;
  let m = t.match(/переведи\s+([\wа-яё]+)|translate\s+([\w]+)|how to say\s+([\w]+)/i);
  if (!m) return null;
  const word = (m[1] || m[2] || m[3] || '').toLowerCase();
  const entry = PHRASES[word];
  if (!entry) return null;
  const wantEn = /англ|english/i.test(t);
  const target = wantEn ? entry.en : entry.ru;
  return target ? `«${word}» → ${target}` : null;
}

/* ================================================================== */
/*  ПРИВЕТСТВИЯ / ПРОЩАНИЯ                                             */
/* ================================================================== */
const GREET = {
  ru: 'Привет! Я Koto Assistant (Alpha v1.0) — готов помочь с вопросами, математикой, кодом и не только. Задайте любой вопрос!',
  en: 'Hi! I am Koto Assistant (Alpha v1.0) — ready to help with questions, math, code and more. Ask me anything!'
};
const WELCOME = {
  ru: 'Привет! Я Koto Assistant (Alpha v1.0).\n\nЯ умею:\n• отвечать на вопросы обо всём\n• решать математику\n• писать код (отдам файлом)\n• переводить слова\n• давать проверенные ссылки\n\nСпросите меня о чём угодно — я готов!',
  en: 'Hi! I am Koto Assistant (Alpha v1.0).\n\nI can answer questions, solve math, write code (delivered as a file), translate words, and share verified links.\n\nAsk me anything!'
};
const BYE = {
  ru: 'До встречи! Если понадоблюсь — пишите.',
  en: 'Goodbye! Feel free to write if you need me.'
};

/* ================================================================== */
/*  FALLBACK — отвечает всегда, но честно                              */
/* ================================================================== */
function fallback(lang, raw) {
  const topic = raw.slice(0, 120);
  if (lang === 'ru') {
    return `Вы спросили: «${topic}».\n\nПопробуйте спросить конкретнее. Я уверенно отвечаю на вопросы о географии, науке, истории, литературе, математике, а также пишу код и перевожу слова. Например: «столица Франции», «сколько будет 12*8», «напиши код на python», «переведи спасибо на английский».`;
  }
  return `You asked: "${topic}".\n\nTry being more specific. I confidently answer questions about geography, science, history, literature, math, and I write code and translate words.`;
}

/* ================================================================== */
/*  ГЛАВНЫЙ ОТВЕТ                                                     */
/* ================================================================== */
function answer(rawText) {
  const raw = String(rawText || '').trim();
  const lang = detectLang(raw);
  const n = norm(raw);
  const low = raw.toLowerCase();

  if (!raw) return { text: (lang === 'ru' ? GREET.ru : GREET.en) };
  if (/^\/start|^старт$/i.test(raw)) return { text: WELCOME.ru };
  if (/^\/help|^помощь$/i.test(raw)) return { text: WELCOME.ru };
  if (/^пока$|^до свидания$|^goodbye$|^bye$/i.test(raw)) return { text: (lang === 'ru' ? BYE.ru : BYE.en) };
  if (/^привет$|^здравствуй|^hello$|^hi$|^你好$|^hola$|^здравствуйте$/i.test(raw)) return { text: (lang === 'ru' ? GREET.ru : GREET.en) };

  if (isBlocked(raw)) return { text: (lang === 'ru' ? CENSOR.ru : CENSOR.en) };

  // эмодзи
  const emoji = tryEmoji(raw);
  if (emoji) return { text: emoji };

  // ссылка (раньше кода, чтобы «открой сайт яндекс» не попало в генерацию кода)
  const link = tryLink(raw);
  if (link) return { text: link };

  // код
  const codeLang = detectCode(raw);
  if (codeLang) {
    const file = genCode(codeLang, raw);
    return {
      text: lang === 'ru'
        ? `Готово! Я написал для вас код. Файл «${file.name}» — скачайте его ниже.`
        : `Done! I wrote the code for you. Download the file "${file.name}" below.`,
      file
    };
  }

  // математика
  const math = tryMath(raw);
  if (math) return { text: math };

  // перевод
  const tr = tryTranslate(raw);
  if (tr) return { text: tr };

  // база знаний (сопоставление по подстроке, терпимо к опечаткам)
  for (const q of KNOWLEDGE) {
    for (const kw of q.k) {
      if (n.includes(kw)) {
        return { text: lang === 'ru' ? q.ru : (q.en || q.ru) };
      }
    }
  }

  // fallback
  return { text: fallback(lang, raw) };
}

module.exports = { answer, detectLang, isBlocked, SYSTEM_PROMPT };