const fs = require("fs");
const vm = require("vm");
const assert = require("assert");

const dataScripts = [
  "data/pgx-rules.js",
  "data/lab-analytes.js",
  "data/medication-knowledge.js",
  "data/evidence-flags.js",
  "data.js"
];

function createHarness(options = {}) {
  const elements = new Map();
  const store = new Map();
  const prompts = [];
  const confirms = [];
  const windowMock = {
    prompt(message, defaultValue) {
      prompts.push({ message, defaultValue });
      return options.promptResponse ?? null;
    },
    confirm(message) {
      confirms.push(message);
      return options.confirmResponse ?? false;
    }
  };
  if (options.supabaseClient) {
    windowMock.PGX_SUPABASE = { url: "https://example.supabase.co", anonKey: "test-key" };
    windowMock.supabase = {
      createClient() {
        return options.supabaseClient;
      }
    };
  }
  const context2d = new Proxy(
    { measureText: (text) => ({ width: text.length * 7 }) },
    {
      get(target, prop) {
        if (!(prop in target)) target[prop] = () => {};
        return target[prop];
      },
      set(target, prop, value) {
        target[prop] = value;
        return true;
      }
    }
  );

  function el(id) {
    if (!elements.has(id)) {
      elements.set(id, {
        value: "",
        textContent: "",
        innerHTML: "",
        className: "",
        files: [],
        width: 680,
        height: 260,
        addEventListener(event, handler) {
          this[`on${event}`] = handler;
        },
        getContext() {
          return context2d;
        }
      });
    }
    return elements.get(id);
  }

  const context = {
    window: windowMock,
    document: { querySelector: el },
    localStorage: {
      getItem(key) {
        return store.get(key) || null;
      },
      setItem(key, value) {
        store.set(key, value);
      }
    },
    console
  };

  vm.createContext(context);
  for (const script of dataScripts) {
    vm.runInContext(fs.readFileSync(script, "utf8"), context);
  }
  vm.runInContext(fs.readFileSync("app.js", "utf8"), context);
  return { el, prompts, confirms, context };
}

function parseManualLab(text) {
  const { el } = createHarness();
  el("#labText").value = text;
  el("#parseLabText").onclick();
  return {
    html: el("#labResults").innerHTML,
    options: el("#labMetric").innerHTML,
    metricList: el("#labMetricList").innerHTML
  };
}

const laboratoryResultTable = `
Дата: 22.12.2026
РЕЗУЛЬТАТЫ ЛАБОРАТОРНЫХ ИССЛЕДОВАНИЙ
Определение аланинаминотрансферазы (АЛТ)
Биоматериал: кровь цельная. Локус: вена.
Тест          Результат          Норма          Отклонение          Критичность          Ед. изм.
отклонения
Определение          42.80          0.00-45.00          -          -          ЕД/л
аланинаминотрансферазы (АЛТ)
Исполнитель:
`;

{
  const { context } = createHarness();
  const parseTable = (text) => context.parseLabReport(text, "Результат лабораторного исследования.pdf", 0);
  const parsed = parseTable(laboratoryResultTable);
  assert.strictEqual(parsed.date, "2026-12-22");
  assert.strictEqual(parsed.values.length, 1);
  assert.strictEqual(parsed.values[0].key, "alt");
  assert.strictEqual(parsed.values[0].value, 42.8);
  assert.strictEqual(parsed.values[0].unit, "ЕД/л");

  const multipleRows = laboratoryResultTable.replace("Исполнитель:",
    "АСТ          19,5          0-40          -          -          ЕД/л\nИсполнитель:");
  assert.strictEqual(JSON.stringify(parseTable(multipleRows).values.map(({ key, value }) => [key, value])),
    JSON.stringify([["alt", 42.8], ["ast", 19.5]]));

  const missingResult = laboratoryResultTable.replace("42.80", "-");
  assert.strictEqual(parseTable(missingResult).values.length, 0, "reference range must not be used as a result");

  const header = laboratoryResultTable.split("\n").find((line) => line.startsWith("Тест"));
  const cases = [
    [
      "Определение тиреотропина,\nтиротропина, тиреоидного гормона          1.35          0.35-4.94          -          -          мкМЕ/мл\n(ТТГ)",
      [["tsh", 1.35, "мкМЕ/мл"]]
    ],
    ["Исследование ферритина          105.00          30.00-400.00          -          -          мкг/л", [["ferritin", 105, "мкг/л"]]],
    ["Определение белков острой фазы          <2.00          0.00-5.00          -          -          мг/л\nС-реактивный белок", [["crp", 2, "мг/л"]]],
    ["Определение лактатдегидрогеназы          167          135-250          -          -          ЕД/л", [["ldh", 167, "ЕД/л"]]],
    ["Определение          27.30          0.00-35.00          -          -          ЕД/л\nаспартатаминотрансферазы (АСТ)", [["ast", 27.3, "ЕД/л"]]],
    [
      [
        "Определение креатинина          81.70          70.00-115.00          -          -          мкмоль/л",
        "высокая или",
        "оптимальная >90;",
        "Скорость клубочковой фильтрации          99.54          29; Существенно          -          -          мл/мин/1,73 м2",
        "сниженная 30 - 44;"
      ].join("\n"),
      [["creatinine", 81.7, "мкмоль/л"], ["egfr", 99.54, "мл/мин/1,73 м2"]]
    ],
    [
      [
        "Определение триглицеридов общих          0.46          0.10-2.30          -          -          мМоль/л",
        "Определение липопротеинов          1.92          >1.00          -          -          мМоль/л",
        "высокой плотности (ЛПВП-альфа)",
        "Определение липопротеинов          1.10          <3.30          -          -          мМоль/л",
        "низкой плотности (ЛПНП-бета)",
        "Определение холестерина общего          3.23          <=5.2          -          -          мМоль/л",
        "Липопротеины очень низкой          0.21          0.26-1.04          отклонение от          Ниже нормы          мМоль/л",
        "плотности (ЛПОНП), пребета-ЛП          нормы          (числовой результат)"
      ].join("\n"),
      [["triglycerides", 0.46, "мМоль/л"], ["hdl", 1.92, "мМоль/л"], ["ldl", 1.1, "мМоль/л"],
        ["total_cholesterol", 3.23, "мМоль/л"], ["vldl", 0.21, "мМоль/л"]]
    ]
  ];
  for (const [body, expected] of cases) {
    const record = parseTable(`${header}\nотклонения\n${body}\nИсполнитель:`);
    assert.deepStrictEqual(Array.from(record.values, ({ key, value, unit }) => [key, value, unit]), expected);
    if (expected[0][0] === "crp") {
      const [restored] = context.observationsToLabRecords([{
        analyte_key: "crp", observed_on: record.date, value: 2, unit: "мг/л", source_line: record.values[0].raw
      }]);
      assert.strictEqual(context.formatLabValue(restored.values[0]), "<2");
    }
  }
}

const medsiBiochemistry = `
Биохимический анализ крови
Дата: 27.07.2023
Фамилия: КУРЕЕВ
Имя: Павел
Дата рождения: 06.06.1981
Врач: Лычева Наталья Юрьевна
Номер заказа: 1003713967
Наименование исследования
Флаг
Результат
Ед. изм.
Нормальные значения
Исследование - (L18.41.02.0.003) C-реактивный белок (СРБ, CRP), биоматериал - Сыворотка крови
C-реактивный белок
1.5
мг/л
0.00-5.00
Исследование - (L18.34.03.0.002) Глюкоза (венозной крови), биоматериал - Сыворотка крови
Глюкоза (венозной крови) (натощак)
4.7
ммоль/л
4.10-5.90
Исследование - (L18.34.01.0.001) Общий белок, биоматериал - Сыворотка крови
Общий белок
72.2
г/л
64.0-83.0
Исследование - (L18.34.06.0.001) Холестерин общий, биоматериал - Сыворотка крови
Холестерин
общий
↑
8.2
ммоль/л
см. комментарий
`;

const result = parseManualLab(medsiBiochemistry);

assert.match(result.html, /27\.07\.2023/, "analysis date should be used");
assert.doesNotMatch(result.html, /06\.06\.1981/, "birth date must not be used");
assert.match(result.html, /C-реактивный белок/, "CRP should be rendered");
assert.match(result.html, /1,5/, "CRP value should be 1.5");
assert.match(result.html, /Холестерин общий/, "total cholesterol should be rendered");
assert.match(result.html, /8,2/, "total cholesterol value should be 8.2");
assert.match(result.options, /value="crp"/, "CRP should be available in metric dropdown");
assert.match(result.options, /value="total_cholesterol"/, "total cholesterol should be available in metric dropdown");

const medsiRowLikePdfText = `
Биохимический анализ крови
Дата: 27.07.2023
Наименование исследования          Флаг          Результат          Ед. изм.          Нормальные значения
Исследование - (L18.41.02.0.003) C-реактивный белок (СРБ, CRP), биоматериал - Сыворотка крови
C-реактивный белок                              1.5          мг/л          0.00-5.00
Исследование - (L18.34.06.0.001) Холестерин общий, биоматериал - Сыворотка крови
Холестерин общий          ↑                    8.2          ммоль/л       см. комментарий
`;

const rowLikeResult = parseManualLab(medsiRowLikePdfText);
assert.match(rowLikeResult.html, /C-реактивный белок/, "row-like CRP should be rendered");
assert.match(rowLikeResult.html, /1,5/, "row-like CRP value should be 1.5");
assert.match(rowLikeResult.html, /Холестерин общий/, "row-like total cholesterol should be rendered");
assert.match(rowLikeResult.html, /8,2/, "row-like total cholesterol value should be 8.2");

const crpWithSampleButNoResult = `
Дата анализа: 03.04.2025
Исследование - C-реактивный белок (СРБ, CRP)
Образец: 987654321
Номер документа: 555123
Пациент: КУРЕЕВ ПАВЕЛ
`;

const falseCrpResult = parseManualLab(crpWithSampleButNoResult);
assert.doesNotMatch(falseCrpResult.html, /C-реактивный белок/, "sample/document numbers must not become CRP values");
assert.doesNotMatch(falseCrpResult.options, /value="crp"/, "CRP should not appear without a result value and unit");

const noReportDateButBirthDate = parseManualLab(`
Клинический анализ крови
Дата рождения: 06.06.1981
Пациент: КУРЕЕВ ПАВЕЛ
Лейкоциты 5.1 10^9/л
`);
assert.doesNotMatch(noReportDateButBirthDate.html, /06\.06\.1981/, "birth date must not be used when report date is absent");

const medsiLipidRows = parseManualLab(`
Дата анализа: 29.05.2024
Холестерин общий          ↑          7.3          ммоль/л          см. комментарий
Холестерин-ЛПНП (липопротеины
низкой плотности)          ↑          4.4          ммоль/л          см. комментарий
`);
assert.match(medsiLipidRows.html, /Холестерин общий[\s\S]*7,3/, "total cholesterol should be 7.3");
assert.match(medsiLipidRows.html, /ЛПНП[\s\S]*4,4/, "LDL should be 4.4");
assert.doesNotMatch(medsiLipidRows.html, /<span>ЛПНП<\/span>[\s\S]*7,3/, "LDL must not reuse total cholesterol value");

const helixRows = parseManualLab(`
Зарегистрирован: 25.03.2026 09:15:04
C-реактивный белок
0.34
мг/л
АЛТ
25.7
Ед/л
АСТ
21.9
Ед/л
Креатинкиназа
133
Ед/л
Ферритин
166.3
мкг/л
Холестерин ЛПВП
1.84
ммоль/л
Коэффициент атерогенности
2.1
`);
assert.match(helixRows.html, /C-реактивный белок[\s\S]*0,34/, "CRP should be 0.34");
assert.match(helixRows.html, /АЛТ[\s\S]*25,7/, "ALT should be 25.7");
assert.match(helixRows.html, /Ферритин[\s\S]*166,3/, "Ferritin should be 166.3");
assert.match(helixRows.html, /ЛПВП[\s\S]*1,84/, "HDL should be 1.84");
assert.doesNotMatch(helixRows.html, /<span>Ферритин<\/span>[\s\S]*133/, "Ferritin must not reuse CK value");
assert.doesNotMatch(helixRows.html, /<span>ЛПВП<\/span>[\s\S]*133/, "HDL must not reuse CK value");

const tshRows = parseManualLab(`
Зарегистрирован: 04.06.2026 08:48:00
Тиреотропный гормон (ТТГ, мЕд/л) в сыворотке крови В процессе
Параметр
Значение
Единица измерения
Референсное значение
Комментарий
ТТГ
0.617
мМЕ/л
0.4 - 4
Технология Alinity,
Abbott (США)
`);
assert.match(tshRows.html, /ТТГ[\s\S]*0,617/, "TSH should be parsed as 0.617 мМЕ/л");
assert.doesNotMatch(tshRows.html, /ТТГ[\s\S]*4<\/span>/, "TSH must not use the reference range as result");
assert.match(tshRows.options, /value="tsh"/, "TSH should be available in metric dropdown");

const helixCbcRows = parseManualLab(`
КУРЕЕВ ПАВЕЛ АЛЕКСЕЕВИЧ (Муж., 06.06.1981, 45 лет)
Зарегистрирован: 14.09.2026 09:38:56
Общеклинический анализ крови с лейкоцитарной формулой
Название/показатель          Результат          Референсные значения
Лейкоциты (WBC)          ▼ 3.91 *10^9/л          4.0 - 10.0
Эритроциты (RBC)          4.52 *10^12/л          4.2 - 5.6
Гемоглобин (HGB)          141 г/л          131 - 172
Гематокрит (HCT)          42.5 %          39 - 50
Средний объем эритроцита (MCV)          94.0 fL          81 - 101
Средн. сод. гемоглобина в эр-те (MCH)          31.2 пг          27 - 35
Средн. конц. гемоглобина в эр-те (MCHC)          332 г/л          300 - 380
Расп. эрит. по V - станд отклон(RDW-SD)          38.8 fL          37 - 54
Расп. эрит. по V - коэф. вариац(RDW-CV)          11.8 %          11.6 - 14.8
Тромбоциты (PLT)          255 *10^9/л          150 - 400
Расп. тромбоцитов по объему (PDW)          16.2 fL          10 - 20
Средний объем тромбоцита (MPV)          9.60 fL          9.4 - 12.4
Коэффициент больших тромбоцитов (P-LCR)          22.8 %          13 - 43
Нейтрофилы (NE)          2.32 *10^9/л          1.8 - 7.7
Лимфоциты (LY)          1.15 *10^9/л          1.0 - 4.8
Моноциты (MO)          0.36 *10^9/л          0.05 - 0.82
Эозинофилы (EO)          0.07 *10^9/л          0.02 - 0.5
Базофилы (BA)          0.01 *10^9/л          0 - 0.08
Нейтрофилы, % (NE%)          59.6 %          47 - 72
Лимфоциты, % (LY%)          29.3 %          19 - 37
Моноциты, % (MO%)          9.1 %          3 - 12
Эозинофилы, % (EO%)          1.8 %          1 - 5
Базофилы, % (BA%)          0.2 %          0 - 1.2
Скорость оседания эритроцитов (СОЭ)
Скорость оседания          6 мм/ч          2 - 15
`);
assert.match(helixCbcRows.html, /Лейкоциты[\s\S]*3,91/, "WBC should be parsed from CBC");
assert.match(helixCbcRows.html, /Эритроциты[\s\S]*4,52/, "RBC should be parsed from CBC");
assert.match(helixCbcRows.html, /Гемоглобин[\s\S]*141/, "hemoglobin should be parsed from CBC");
assert.match(helixCbcRows.html, /Тромбоциты[\s\S]*255/, "platelets should be parsed from CBC");
assert.match(helixCbcRows.html, /Нейтрофилы[\s\S]*2,32/, "absolute neutrophils should be parsed from CBC");
assert.match(helixCbcRows.html, /Нейтрофилы, %[\s\S]*59,6/, "neutrophil percent should be parsed from CBC");
assert.match(helixCbcRows.html, /СОЭ[\s\S]*6/, "ESR should be parsed from CBC");
assert.match(helixCbcRows.options, /value="wbc"/, "WBC should be available in metric dropdown");
assert.match(helixCbcRows.options, /value="platelets"/, "platelets should be available in metric dropdown");
assert.match(helixCbcRows.options, /value="esr"/, "ESR should be available in metric dropdown");
assert.match(helixCbcRows.metricList, /Клинический анализ крови/, "CBC metrics should be grouped");
assert.match(helixCbcRows.metricList, /Лейкоцитарная формула/, "white blood cell formula metrics should be grouped");
assert.match(helixCbcRows.metricList, /<details class="metric-group"/, "metric groups should be collapsible");
assert.match(helixCbcRows.metricList, /latest-upload-dot/, "latest upload metrics should be marked with a dot");
assert.doesNotMatch(helixCbcRows.metricList, /последняя загрузка/, "latest upload marker should not add noisy text");

const tshFirstResult = `
Зарегистрирован: 04.06.2026 08:48:00
ТТГ
0.617
мМЕ/л
`;
const tshSecondResult = `
Зарегистрирован: 04.06.2026 08:48:00
ТТГ
2.5
мМЕ/л
`;

const cancelHarness = createHarness({ promptResponse: "1" });
cancelHarness.el("#labText").value = tshFirstResult;
cancelHarness.el("#parseLabText").onclick();
cancelHarness.el("#labText").value = tshSecondResult;
cancelHarness.el("#parseLabText").onclick();
assert.strictEqual(cancelHarness.prompts.length, 1, "conflicting TSH upload should ask the user");
assert.match(cancelHarness.el("#labStatus").textContent, /Загрузка отменена/, "cancel choice should stop new data upload");
assert.match(cancelHarness.el("#labResults").innerHTML, /ТТГ[\s\S]*0,617/, "cancel choice should keep old TSH value");
assert.doesNotMatch(cancelHarness.el("#labResults").innerHTML, /ТТГ[\s\S]*2,5/, "cancel choice should not add new TSH value");

const replaceHarness = createHarness({ promptResponse: "2" });
replaceHarness.el("#labText").value = tshFirstResult;
replaceHarness.el("#parseLabText").onclick();
replaceHarness.el("#labText").value = tshSecondResult;
replaceHarness.el("#parseLabText").onclick();
assert.match(replaceHarness.el("#labStatus").textContent, /Заменено 1/, "replace choice should report replacement");
assert.doesNotMatch(replaceHarness.el("#labResults").innerHTML, /ТТГ[\s\S]*0,617/, "replace choice should remove old TSH value");
assert.match(replaceHarness.el("#labResults").innerHTML, /ТТГ[\s\S]*2,5/, "replace choice should add new TSH value");

const keepHarness = createHarness({ promptResponse: "3" });
keepHarness.el("#labText").value = tshFirstResult;
keepHarness.el("#parseLabText").onclick();
keepHarness.el("#labText").value = tshSecondResult;
keepHarness.el("#parseLabText").onclick();
assert.match(keepHarness.el("#labStatus").textContent, /оставлены рядом: 1/, "keep choice should report parallel values");
assert.match(keepHarness.el("#labResults").innerHTML, /ТТГ[\s\S]*0,617/, "keep choice should keep old TSH value");
assert.match(keepHarness.el("#labResults").innerHTML, /ТТГ[\s\S]*2,5/, "keep choice should add new TSH value");
assert.match(keepHarness.el("#labResults").innerHTML, /Коллекция анализов/, "lab history should render collection grouping");
assert.match(keepHarness.el("#labResults").innerHTML, /2026/, "lab history grouping should show record years");
assert.match(keepHarness.el("#labResults").innerHTML, /Статус: Готово/, "lab history should show processing status");

const lipidRiskHarness = createHarness();
lipidRiskHarness.el("#labText").value = "Дата анализа: 01.01.2026\nЛПНП 2.6 ммоль/л";
lipidRiskHarness.el("#parseLabText").onclick();
lipidRiskHarness.el("#labText").value = "Дата анализа: 15.01.2026\nТТГ 1.2 мМЕ/л";
lipidRiskHarness.el("#parseLabText").onclick();
assert.match(
  lipidRiskHarness.el("#labInsights").innerHTML,
  /ЛПНП выше персональной цели/,
  "older abnormal LDL should remain visible when a later upload does not include LDL"
);

const lipidRecoveryHarness = createHarness();
lipidRecoveryHarness.el("#labText").value = "Дата анализа: 01.01.2026\nЛПНП 2.6 ммоль/л";
lipidRecoveryHarness.el("#parseLabText").onclick();
lipidRecoveryHarness.el("#labText").value = "Дата анализа: 01.02.2026\nЛПНП 1.6 ммоль/л";
lipidRecoveryHarness.el("#parseLabText").onclick();
assert.match(
  lipidRecoveryHarness.el("#labInsights").innerHTML,
  /ЛПНП вернулся в допустимые границы/,
  "LDL recovery should be shown when the latest chronological LDL is normal after abnormal"
);
lipidRecoveryHarness.el("#labText").value = "Дата анализа: 01.03.2026\nЛПНП 1.5 ммоль/л";
lipidRecoveryHarness.el("#parseLabText").onclick();
assert.doesNotMatch(
  lipidRecoveryHarness.el("#labInsights").innerHTML,
  /ЛПНП вернулся в допустимые границы|ЛПНП выше персональной цели/,
  "stable normal LDL after recovery should not keep showing LDL warning"
);

const persistentLdlHarness = createHarness();
persistentLdlHarness.el("#labText").value = "Дата анализа: 01.01.2026\nЛПНП 2.6 ммоль/л";
persistentLdlHarness.el("#parseLabText").onclick();
persistentLdlHarness.el("#labText").value = "Дата анализа: 01.02.2026\nЛПНП 2.4 ммоль/л";
persistentLdlHarness.el("#parseLabText").onclick();
assert.match(
  persistentLdlHarness.el("#labInsights").innerHTML,
  /Отклонение сохраняется 2 измерения подряд/,
  "persistent abnormal LDL should mention repeated abnormal measurements"
);

{
  const { context, el } = createHarness();
  const table = laboratoryResultTable
    .replaceAll("аланинаминотрансферазы (АЛТ)", "С-реактивный белок")
    .replace("42.80", "<2.00")
    .replace("ЕД/л", "мг/л");
  const records = [
    context.parseLabReport("C-реактивный белок 8 мг/л", "2026-11-22.pdf"),
    context.parseLabReport(table, "2026-12-22.pdf"),
    context.parseLabReport("C-реактивный белок 3 мг/л", "2027-01-22.pdf")
  ];
  assert.notStrictEqual(context.labValueIdentity(records[1].values[0]),
    context.labValueIdentity({ ...records[1].values[0], raw: "" }));
  context.addLabRecordsWithConflictResolution(records.slice(0, 2));
  assert.doesNotMatch(el("#labInsights").innerHTML, /C-реактивный белок вернулся/);
  context.addLabRecordsWithConflictResolution(records.slice(2));
  assert.doesNotMatch(el("#labInsights").innerHTML, /C-реактивный белок вернулся/);

  const chart = el("#labChart").getContext("2d");
  const strokes = [];
  const labels = [];
  let path;
  chart.beginPath = () => { path = []; };
  chart.moveTo = (x, y) => path.push(["move", x, y]);
  chart.lineTo = (x, y) => path.push(["line", x, y]);
  chart.arc = () => path.push(["circle"]);
  chart.stroke = () => strokes.push({ width: chart.lineWidth, path });
  chart.fillText = (label) => labels.push(label);
  context.drawLabChart("crp");
  const trend = strokes.find((stroke) => stroke.width === 3);
  assert.deepStrictEqual(trend.path.map(([command]) => command), ["move", "move"]);
  const arrow = strokes.find((stroke) => stroke.width === 2 && stroke.path.length === 5);
  assert.ok(arrow && arrow.path[1][2] > arrow.path[0][2], "upper limit should have a downward arrow");
  assert.ok(labels.includes("<2"));

  const canvas = el("#labChart");
  const tooltip = el("#labChartTooltip");
  const tooltipDate = el("#labChartTooltipDate");
  const tooltipValue = el("#labChartTooltipValue");
  const marker = el("#labChartActivePoint");
  marker.style = {};
  marker.classList = { toggle: (name, value) => { marker.className = value ? name : ""; } };
  Object.assign(canvas, {
    clientWidth: 320, clientHeight: 220, clientLeft: 1, clientTop: 1,
    getBoundingClientRect: () => ({ left: 20, top: 30 })
  });
  Object.assign(tooltip, { style: {}, offsetWidth: 180, offsetHeight: 32 });
  context.drawLabChart("crp");
  const point = vm.runInContext("labChartPoints[1]", context);
  canvas.onpointermove({ pointerType: "mouse", clientX: 21 + point.x, clientY: 31 + point.y });
  assert.strictEqual(tooltip.hidden, false);
  assert.match(tooltipDate.textContent, /22 декабря 2026/);
  assert.strictEqual(tooltipDate.dateTime, "2026-12-22");
  assert.strictEqual(tooltipValue.textContent, "<2 мг/л");
  assert.strictEqual(marker.hidden, false);
  assert.strictEqual(marker.className, "is-limit");
  canvas.onpointerleave({ pointerType: "mouse" });
  assert.strictEqual(tooltip.hidden, true);
  assert.strictEqual(marker.hidden, true);
  canvas.onclick({ clientX: 21 + point.x, clientY: 31 + point.y });
  assert.strictEqual(tooltip.hidden, false);
  canvas.onkeydown({ key: "ArrowRight", preventDefault() {} });
  assert.match(tooltipDate.textContent, /22 января 2027/);
  assert.strictEqual(tooltipValue.textContent, "3 мг/л");
  canvas.onkeydown({ key: "End", preventDefault() {} });
  assert.strictEqual(tooltip.style.left, "222px", "tooltip keeps a margin at the right edge");
  const exact = vm.runInContext("labChartPoints[2]", context);
  assert.strictEqual(marker.className, "");
  assert.strictEqual(marker.style.left, `${exact.x + 1}px`);
  assert.strictEqual(marker.style.top, `${exact.y + 1}px`);
  canvas.onkeydown({ key: "Escape" });
  assert.strictEqual(tooltip.hidden, true);
}

{
  const { context } = createHarness();
  const textContext = { measureText: () => ({ width: 35 }) };
  const dates = ["01.02", "27.02", "29.03", "15.04", "22.12"];
  const fit = (width) => context.fitLabChartLabels(textContext,
    dates.map((text, index) => ({ text, x: 25 + index * (width - 50) / 4 })), width);
  const desktop = fit(680);
  const mobile = fit(210);
  assert.strictEqual(desktop.length, dates.length);
  assert.ok(mobile.length < desktop.length);
  assert.strictEqual(mobile[0].text, dates[0]);
  assert.strictEqual(mobile.at(-1).text, dates.at(-1));
  assert.ok(mobile.every((label, index) => !index || label.left - mobile[index - 1].right >= 8));
}

{
  const { context, el } = createHarness();
  const canvas = el("#labChart");
  const selected = el("#labMetric");
  const updated = el("#labChartsNew");
  const position = el("#labChartPosition");
  const radioGroup = { open: false };
  const radios = ["ldl", "alt", "ast"].map((value) => ({ value, closest: () => radioGroup }));
  el("#labMetricList").querySelectorAll = () => radios;

  context.addLabRecordsWithConflictResolution([
    context.parseLabReport("ЛПНП 2.4 ммоль/л", "2026-10-22.pdf")
  ]);
  assert.strictEqual(el("#nextLabChart").hidden, true);
  context.addLabRecordsWithConflictResolution([
    context.parseLabReport("АЛТ 42.8 Ед/л\nАСТ 27.3 Ед/л", "2026-12-22.pdf")
  ]);
  assert.strictEqual(selected.value, "ldl");
  assert.strictEqual(el("#nextLabChart").hidden, false);
  el("#nextLabChart").onclick();
  assert.strictEqual(selected.value, "alt");
  assert.strictEqual(radios[1].checked, true);
  assert.strictEqual(radioGroup.open, true);
  el("#previousLabChart").onclick();
  assert.strictEqual(selected.value, "ldl");

  updated.checked = true;
  updated.onchange();
  assert.strictEqual(selected.value, "alt");
  assert.strictEqual(position.textContent, "1 / 2");

  const touch = { pointerType: "touch", pointerId: 1, clientX: 180, clientY: 100 };
  canvas.onpointerdown(touch);
  canvas.onpointerup({ ...touch, clientX: 165, clientY: 170 });
  assert.strictEqual(selected.value, "alt", "vertical scroll keeps the current chart");
  canvas.onpointerdown(touch);
  canvas.onpointerup({ ...touch, clientX: 120 });
  assert.strictEqual(selected.value, "ast");
  assert.strictEqual(position.textContent, "2 / 2");
  canvas.onclick({});
  el("#nextLabChart").onclick();
  assert.strictEqual(selected.value, "ast", "navigation stops at the last chart");
  canvas.onpointerdown(touch);
  canvas.onpointercancel();
  canvas.onpointerup({ ...touch, clientX: 240 });
  assert.strictEqual(selected.value, "ast", "cancelled swipe keeps the current chart");
  canvas.onpointerdown(touch);
  canvas.onpointerup({ ...touch, clientX: 240 });
  assert.strictEqual(selected.value, "alt");

  el("#labMetricList").onchange({ target: { value: "ldl", matches: () => true } });
  assert.strictEqual(updated.checked, false);
  assert.strictEqual(el("#labChartsAll").checked, true);
  assert.strictEqual(selected.value, "ldl");
  assert.strictEqual(position.textContent, "1 / 3");
}

const duplicateMetricHarness = createHarness();
duplicateMetricHarness.el("#labText").value = "Дата анализа: 01.02.2026\nЛПНП 1.5 ммоль/л";
duplicateMetricHarness.el("#parseLabText").onclick();
duplicateMetricHarness.el("#labText").value = "Дата анализа: 01.02.2026\nЛПНП 1.5 ммоль/л";
duplicateMetricHarness.el("#parseLabText").onclick();
assert.strictEqual(
  duplicateMetricHarness.context.labMetricCounts().ldl,
  1,
  "duplicate lab uploads with the same date, metric and value should count as one metric value"
);
assert.strictEqual(
  duplicateMetricHarness.context.labMetricHistory("ldl").length,
  1,
  "duplicate lab uploads should produce one chart point"
);
assert.match(
  duplicateMetricHarness.el("#labMetricList").innerHTML,
  /ЛПНП[\s\S]*1 значение/,
  "metric list should show unique values, not duplicate uploaded rows"
);

const olderUploadHarness = createHarness();
olderUploadHarness.el("#labText").value = "Дата анализа: 01.09.2026\nЛПНП 1.5 ммоль/л";
olderUploadHarness.el("#parseLabText").onclick();
const olderUploadedLater = olderUploadHarness.context.parseLabReport(
  "ЛПНП 2.9 ммоль/л",
  "анализы_01.01.2026_куреев-павел.pdf",
  new Date("2026-09-16T10:00:00Z").getTime()
);
olderUploadHarness.context.addLabRecordsWithConflictResolution([olderUploadedLater]);
assert.strictEqual(
  olderUploadHarness.context.latestLabValues().ldl.date,
  "2026-09-01",
  "older reports uploaded later must not replace the latest chronological LDL value"
);
assert.doesNotMatch(
  olderUploadHarness.el("#labInsights").innerHTML,
  /ЛПНП выше персональной цели/,
  "older abnormal LDL uploaded later should not create an active warning when newer LDL is normal"
);
assert.match(
  olderUploadHarness.el("#labResults").innerHTML,
  /01\.01\.2026[\s\S]*ЛПНП[\s\S]*2,9/,
  "older reports should still be added to the chronological lab history"
);
const repairedCloudRecords = olderUploadHarness.context.observationsToLabRecords([
  {
    id: "observation-1",
    document_id: "document-1",
    analyte_key: "ldl",
    analyte_label: "ЛПНП",
    observed_on: "2026-09-16",
    value: 2.9,
    unit: "ммоль/л",
    source_line: "ЛПНП 2.9 ммоль/л",
    source_documents: {
      file_name: "анализы_01.01.2026_куреев-павел.pdf",
      status: "parsed",
      created_at: "2026-09-16T10:00:00Z",
      updated_at: "2026-09-16T10:00:00Z"
    }
  }
]);
assert.strictEqual(
  repairedCloudRecords[0].date,
  "2026-01-01",
  "cloud lab rows with upload-date observed_on should recover report date from filename"
);

const deleteCancelHarness = createHarness({ confirmResponse: false });
deleteCancelHarness.el("#labText").value = tshFirstResult;
deleteCancelHarness.el("#parseLabText").onclick();
deleteCancelHarness.el("#clearLabs").onclick();
assert.strictEqual(deleteCancelHarness.confirms.length, 1, "lab deletion should ask for confirmation");
assert.match(deleteCancelHarness.confirms[0], /Удалить результаты анализа/, "confirmation should explain destructive action");
assert.match(deleteCancelHarness.el("#labResults").innerHTML, /ТТГ[\s\S]*0,617/, "cancelled deletion should keep lab history");

const deleteConfirmHarness = createHarness({ confirmResponse: true });
deleteConfirmHarness.el("#labText").value = tshFirstResult;
deleteConfirmHarness.el("#parseLabText").onclick();
deleteConfirmHarness.el("#clearLabs").onclick();
assert.match(deleteConfirmHarness.el("#labStatus").textContent, /История анализов очищена/, "confirmed deletion should clear lab history");
assert.doesNotMatch(deleteConfirmHarness.el("#labResults").innerHTML, /ТТГ/, "confirmed deletion should remove lab result");

function createPagedSupabaseClient(rows) {
  return {
    auth: {
      async getSession() {
        return { data: { session: null } };
      },
      onAuthStateChange() {}
    },
    from(table) {
      assert.strictEqual(table, "lab_observations", "paged lab fetch should query lab_observations");
      const builder = {
        select() { return builder; },
        eq() { return builder; },
        order() { return builder; },
        async range(from, to) {
          return { data: rows.slice(from, to + 1), error: null };
        }
      };
      return builder;
    }
  };
}

(async () => {
  const pagedRows = Array.from({ length: 1001 }, (_, index) => ({
    id: `observation-${index}`,
    document_id: `document-${index}`,
    analyte_key: "ldl",
    analyte_label: "ЛПНП",
    observed_on: "2026-01-01",
    value: index,
    unit: "ммоль/л",
    source_line: `ЛПНП ${index} ммоль/л`,
    source_documents: {
      file_name: `analysis-${index}.pdf`,
      status: "parsed",
      created_at: "2026-09-16T10:00:00Z",
      updated_at: "2026-09-16T10:00:00Z"
    }
  }));
  const pagedHarness = createHarness({ supabaseClient: createPagedSupabaseClient(pagedRows) });
  const fetched = await pagedHarness.context.fetchCloudLabObservations("profile-1");
  assert.strictEqual(fetched.error, null, "paged cloud lab fetch should finish without error");
  assert.strictEqual(fetched.data.length, 1001, "cloud lab fetch should read rows after Supabase's first 1000-row page");

  console.log("lab parser tests passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
