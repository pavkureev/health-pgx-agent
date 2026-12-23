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

const elements = new Map();
const store = new Map();
const context2d = new Proxy(
  {},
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
      hidden: false,
      open: false,
      width: 680,
      height: 260,
      addEventListener(event, handler) {
        this[`on${event}`] = handler;
      },
      querySelector(selector) {
        return el(`${id} ${selector}`);
      },
      focus() {},
      setAttribute() {},
      removeAttribute() {},
      showModal() { this.open = true; },
      close() { this.open = false; },
      getContext() {
        return context2d;
      }
    });
  }
  return elements.get(id);
}

const context = {
  window: {},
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
vm.runInContext(fs.readFileSync("js/pgx-extensions.js", "utf8"), context);

const conclusion = `
Заключение
Диагноз: артериальная гипертензия, дислипидемия.
Назначено:
Розувастатин 10 мг вечером
Клопидогрел 75 мг утром
Омепразол 20 мг 1 раз в день
`;

const parsed = context.parseDoctorConclusion(conclusion);
assert.ok(parsed.diagnoses.some((item) => item.key === "hypertension"), "hypertension should be detected");
assert.ok(parsed.diagnoses.some((item) => item.key === "dyslipidemia"), "dyslipidemia should be detected");
assert.ok(parsed.medications.some((item) => item.name === "Розувастатин"), "rosuvastatin should be detected");
assert.ok(parsed.medications.some((item) => item.name === "Клопидогрел"), "clopidogrel should be detected");
assert.ok(parsed.medications.some((item) => item.name === "Омепразол"), "omeprazole should be detected");
assert.ok(parsed.medications.every((item) => item.sourceLine.length < 120), "medication source line should stay compact");

const reviewDemo = fs.readFileSync("tests/fixtures/doctor-review-demo.txt", "utf8");
for (const text of [
  reviewDemo,
  reviewDemo.replace("повторном", "следующем"),
  reviewDemo.replace("На повторном приёме: обсудить", "Обсудить")
]) {
  const demo = context.parseDoctorConclusion(text);
  assert.strictEqual(demo.medications.map(item => item.substance).join("|"), "pantoprazole|sodium-alginate");
  assert.match(demo.medications[0].dose, /^20\s*мг, 1 раз в день\.?$/);
  assert.strictEqual(demo.medications[0].sourceLine, "Пантопразол 20 мг, 1 раз в день.");
  assert.match(demo.medications[1].dose, /^после еды/);
  assert.strictEqual(demo.questions.length, 1);
  assert.match(demo.questions[0], /нужен ли фамотидин/);
}

const noisyConclusion = `
Анамнез: ранее принимал омепразол и ибупрофен, сейчас отменены.
Диагноз: дислипидемия.
Рекомендовано:
1. Розувастатин 10 мг вечером после еды.
2. Клопидогрел 75 мг утром.
Контроль анализов через 8 недель.
`;
const noisyParsed = context.parseDoctorConclusion(noisyConclusion);
assert.strictEqual(
  noisyParsed.medications.map((item) => item.name).sort().join(","),
  ["Клопидогрел", "Розувастатин"].sort().join(","),
  "only active recommendation lines should become medications"
);

const therapistProtocol = `
Специализация: Врач-терапевт участковый
Диагноз:
Гастроэзофагеальный рефлекс с эзофагитом
Эрозивный рефлюкс-эзофагит ст А по LA классификации. Эндоскопические признаки
аксиальной хиатальной грыжи. Эндоскопические признаки поверхностного очагового гастрита.
Эндоскопические признаки бульбита. Экспресс-тест на HP Положительный (+).

Рекомендовано лечение:
Рабепразол 20мг - по 1 таб 2 раза в день за 30 мин до еды 30 дней
Амоксиклав 1000мг - 2 раза в день
Кларитромицин 500 мг - 2 раза в день
Де-нол 120 мг - по 2 кап 2 раза в день во время еды 14 дней
`;
const protocolParsed = context.parseDoctorConclusion(therapistProtocol);
const protocolDiagnosisKeys = protocolParsed.diagnoses.map((item) => item.key);
["gerd", "erosive_esophagitis", "hiatal_hernia", "gastritis_bulbitis", "hp_positive"].forEach((key) => {
  assert.ok(protocolDiagnosisKeys.includes(key), `${key} diagnosis should be detected`);
});
assert.strictEqual(protocolParsed.medications.length, 4, "therapist protocol should produce four active medications");
assert.strictEqual(
  protocolParsed.diagnoses.map((item) => `${item.key}:${item.attention.label}`).join("|"),
  [
    "hp_positive:Требует скорейшего лечения",
    "erosive_esophagitis:Требует лечения",
    "gerd:Требует наблюдения",
    "gastritis_bulbitis:Требует наблюдения",
    "hiatal_hernia:Физиологическая особенность"
  ].join("|"),
  "therapist protocol diagnoses should include attention labels"
);
assert.strictEqual(
  protocolParsed.medications.map((item) => item.name).join("|"),
  ["Рабепразол", "Амоксиклав", "Кларитромицин", "Де-нол"].join("|")
);
assert.strictEqual(
  protocolParsed.medications.map((item) => item.dose).join("|"),
  [
    "20мг - по 1 таб 2 раза в день за 30 мин до еды 30 дней",
    "1000мг - 2 раза в день",
    "500мг - 2 раза в день",
    "120мг - по 2 кап 2 раза в день во время еды 14 дней"
  ].join("|")
);
const protocolSignals = context.doctorConclusionSignals(protocolParsed);
assert.ok(protocolSignals.some((item) => item.title === "HP+ и схема эрадикации"), "HP eradication cross-check should exist");
assert.ok(protocolSignals.some((item) => item.title === "Рефлюкс-эзофагит и ИПП"), "GERD/PPI cross-check should exist");

const compactProtocol = `
Специализация: Врач-терапевт участковый
Диагноз: Гастроэзофагеальный рефлекс с эзофагитом. Эрозивный рефлюкс-эзофагит ст А по LA классификации. Эндоскопические признаки аксиальной хиатальной грыжи. Эндоскопические признаки поверхностного очагового гастрита. Эндоскопические признаки бульбита. Экспресс-тест на HP Положительный (+).
Рекомендации: Рабепразол 20мг - по 1 таб 2 раза в день за 30 мин до еды 30 дней Амоксиклав 1000мг - 2 раза в день Кларитромицин 500 мг - 2 раза в день Де-нол 120 мг - по 2 кап 2 раза в день во время еды 14 дней
`;
const compactParsed = context.parseDoctorConclusion(compactProtocol);
assert.strictEqual(
  compactParsed.diagnoses.map((item) => item.label).join("|"),
  [
    "Helicobacter pylori положительный",
    "Эрозивный рефлюкс-эзофагит",
    "Гастроэзофагеальный рефлюкс / ГЭРБ",
    "Поверхностный очаговый гастрит / бульбит",
    "Аксиальная хиатальная грыжа"
  ].join("|"),
  "compact therapist protocol should keep only real diagnoses"
);
assert.strictEqual(
  compactParsed.medications.map((item) => item.name).join("|"),
  ["Рабепразол", "Амоксиклав", "Кларитромицин", "Де-нол"].join("|"),
  "compact therapist protocol should detect all medications"
);

const gastroenterologistProtocol = `
Семейный анамнез: дед умер от рака желудка.
Анамнез: ранее принимал Омез, сейчас в рекомендациях не указан.
Жалобы: изжога, боли.
Заключение:
Гастродуоденит с наличием множественных эрозий и язвенного дефекта (23.12.23: 0.5х0.2 см) препилорического отдела желудка

Рекомендации:
Ганатон - 50 мг 1 таб х 3 р/д за 30 мин до завтрака, обеда. ужина 1 месяц
АЛЬФАЗОКС, Р-Р ДЛЯ ПРИЕМА ВНУТРЬ 10 МЛ - ПАКЕТИК-САШЕ N
20, по 1 пак. 3 раз/дн., длительность 30 дн., внутрь (per os), 1 пакетик х 3 р/д через 15-20 мин после
завтрака, обеда, ужина в течение 1 месяца.
Фамотидин 40 МГ - 1 таб. 1 раз/дн.,
длительность 30 дн., внутрь
Нексиум - ТАБ., ПОКР. ОБОЛОЧКОЙ, 40 МГ - по 1 таб. 2 раз/дн., длительность 14 дн.,
внутрь (per os), 40 мг 1 таб х 2 р/д за 30 мин до завтрака и ужина 14 дней, далее 40 мг 1 таб х 1 р/д за 30
мин до завтрака 14 дней, далее коррекция терапии у гастроэнтеролога по результатам ЭГДС.
`;
const gastroParsed = context.parseDoctorConclusion(gastroenterologistProtocol);
assert.strictEqual(
  gastroParsed.diagnoses.map((item) => item.label).join("|"),
  "Гастродуоденит с эрозиями и язвенным дефектом",
  "family oncology history should not become a diagnosis"
);
assert.strictEqual(
  gastroParsed.medications.map((item) => item.name).join("|"),
  ["Ганатон", "АЛЬФАЗОКС", "Фамотидин", "Нексиум"].join("|"),
  "gastroenterologist protocol should detect all prescribed medications"
);
assert.ok(
  !gastroParsed.medications.some((item) => item.name === "Омез"),
  "anamnesis medications should not become active prescriptions"
);
assert.ok(
  gastroParsed.medications.find((item) => item.name === "Ганатон").dose.includes("50мг 1 таб х 3 р/д"),
  "Ganaton regimen should be attached to Ganaton"
);
assert.ok(
  gastroParsed.medications.find((item) => item.name === "АЛЬФАЗОКС").dose.includes("1 пакетик х 3 р/д"),
  "multiline Alphazox regimen should stay attached to Alphazox"
);
assert.ok(
  gastroParsed.medications.find((item) => item.name === "Нексиум").dose.includes("40мг 1 таб х 2 р/д"),
  "multiline Nexium regimen should stay attached to Nexium"
);

const extractedGastroPdfText = `
История настоящего заболевания: По поводу лечения связки принимал Ксефокам 11 дней, позже на
фоне болезненности в эпигастрии травматологом рекомендовано начать прием Омеза, на момент осмотра
принимает 6 дней. На фоне приема Омеза болезненность в эпигастрии не уменьшается.
Лекарства на постоянной основе: Омез, Артро, Коллаген.
Со слов, рекомендованные препараты (Нексиум, Ганатон) принимать не начинал.
Заключение по диагнозу:
Основное заболевание:  (предварительный)  Гастродуоденит с наличием множественных эрозий и
язвенного дефекта (23.12.23: 0.5х0.2 см) препилорического отдела желудка, ассоциированный с Нр? с
НПВС? обострение. (K29.7)
Общие рекомендации: Ганатон 50 мг 1 таб х 3 р/д за 30 мин до завтрака, обеда. ужина 1 месяц (начать
прием).
Повторная явка с результатами гистологии.
Медикаментозная терапия:  АЛЬФАЗОКС, Р-Р ДЛЯ ПРИЕМА ВНУТРЬ 10 МЛ, ПАКЕТИК-САШЕ N
20, по 1 пак. 3  раз/дн., длительность 30 дн., внутрь (per os), 1 пакетик х 3 р/д через 15-20 мин после
завтрака, обеда, ужина в течение 1 месяца. Не пить и не есть 30-40 мин после приема препарата.
Фамотидин (ФАМОТИДИН-АКОС ТАБ., ПОКР. ПЛЕНОЧНОЙ ОБОЛ., 40 МГ), по 1 таб. 1  раз/дн.,
длительность 30 дн., внутрь (per os), 40 мг 1 таб х 1 р/д на ночь перед сном 1 месяц
Эзомепразол (НЕКСИУМ® ТАБ., ПОКР. ОБОЛОЧКОЙ, 40 МГ), по 1 таб. 2  раз/дн., длительность 14 дн.,
внутрь (per os), 40 мг 1 таб х 2 р/д за 30 мин до завтрака и ужина 14 дней, далее 40 мг 1 таб х 1 р/д за 30
мин до завтрака 14 дней, далее коррекция терапии у гастроэнтеролога по результатам ЭГДС.
Назначена повторная явка на 29.12.2023.
`;
const extractedGastroParsed = context.parseDoctorConclusion(extractedGastroPdfText);
assert.strictEqual(
  extractedGastroParsed.medications.map((item) => item.name).join("|"),
  ["Ганатон", "АЛЬФАЗОКС", "Фамотидин", "Эзомепразол"].join("|"),
  "real extracted gastro PDF text should use only active recommendation blocks"
);
assert.ok(
  !extractedGastroParsed.medications.some((item) => item.name === "Омез"),
  "Omez in disease history and permanent medications should not become an active prescription"
);
assert.ok(
  extractedGastroParsed.medications.find((item) => item.name === "Ганатон").dose.includes("50мг 1 таб х 3 р/д"),
  "real extracted Ganaton regimen should stay attached"
);
assert.ok(
  extractedGastroParsed.medications.find((item) => item.name === "Эзомепразол").dose.includes("40мг 1 таб х 2 р/д"),
  "real extracted esomeprazole regimen should stay attached"
);

const dermatologistProtocol = `
Пациент отмечает, что ранее использовал другие наружные средства, сейчас они не назначены.
Заключение:
Дерматит, требуется очное наблюдение у дерматовенеролога.

Рекомендации:
-Протопик 0,1 % мазь 2 раза в день, 30 дней.
-Плаквенил 200 мг, по 1 таб 2 раза в день, 30 дней.
Принимать во время еды.
-Фотозащита: Антгелиос невесомый флюид или Фотодерм аквафлюид или Виши невесомый флюид солнцезащитный
Себорейный дерматит: Кето+ шампунь 3 раза в неделю на кожу вч головы (нанести, вспенить, смыть через 3-5 минут) в течение месяца.
`;
const dermatologistParsed = context.parseDoctorConclusion(dermatologistProtocol);
assert.strictEqual(
  dermatologistParsed.medications.map((item) => item.name).join("|"),
  ["Протопик", "Плаквенил", "Фотозащита", "Кето+"].join("|"),
  "dermatologist protocol should detect new active prescriptions"
);
assert.ok(
  dermatologistParsed.medications.find((item) => item.name === "Протопик").dose.includes("0,1 % мазь 2 раза в день"),
  "Protopic regimen should stay attached"
);
assert.ok(
  dermatologistParsed.medications.find((item) => item.name === "Плаквенил").dose.includes("200мг, по 1 таб 2 раза в день"),
  "Plaquenil regimen should stay attached"
);
assert.ok(
  dermatologistParsed.medications.find((item) => item.name === "Плаквенил").dose.includes("Принимать во время еды"),
  "separate Plaquenil food instruction should stay attached"
);
assert.ok(
  dermatologistParsed.medications.find((item) => item.name === "Кето+").dose.includes("3 раза в неделю"),
  "Keto+ shampoo regimen should stay attached"
);
assert.strictEqual(
  dermatologistParsed.medications.find((item) => item.name === "Фотозащита").substanceLabel,
  "Фотозащита SPF",
  "photoprotection should stay grouped as a care recommendation"
);

context.saveCurrentMedications([
  {
    id: "previous-plaquenil",
    name: "Плаквенил",
    substance: "hydroxychloroquine",
    substanceLabel: "Гидроксихлорохин",
    sourceName: "doctor conclusion",
    doctorConclusionId: "doctor-previous",
    needsConfirmation: false,
    recognitionStatus: "confirmed"
  }
]);
const dermatologistSyncSkippedDuplicate = context.syncDoctorMedicationsToProfile(dermatologistParsed, {
  doctorConclusionId: "doctor-current",
  recognitionStatus: "confirmed",
  needsConfirmation: false,
  loadedAt: "2026-09-09T10:00:00.000Z"
});
assert.strictEqual(dermatologistSyncSkippedDuplicate.added, 3, "duplicate medication should be skipped on protocol load");
assert.strictEqual(dermatologistSyncSkippedDuplicate.duplicates.join("|"), "Плаквенил", "duplicate medication should be reported");
assert.strictEqual(
  context.currentMedications().filter((item) => item.substance === "hydroxychloroquine").length,
  1,
  "duplicate should not create a second course"
);
assert.strictEqual(
  context.currentMedications().find((item) => item.substance === "hydroxychloroquine").lastLoadedAt,
  "2026-09-09T10:00:00.000Z",
  "duplicate should update the last loaded timestamp"
);
context.saveCurrentMedications([]);

context.saveCurrentMedications([
  {
    id: "duplicate-plaquenil-a",
    name: "Плаквенил",
    substance: "hydroxychloroquine",
    substanceLabel: "Гидроксихлорохин",
    dose: "200 мг",
    lastLoadedAt: "2026-09-01T10:00:00.000Z"
  },
  {
    id: "duplicate-plaquenil-b",
    name: "Плаквенил",
    substance: "hydroxychloroquine",
    substanceLabel: "Гидроксихлорохин",
    dose: "200 мг 2 раза в день",
    lastLoadedAt: "2026-09-09T10:00:00.000Z"
  },
  {
    id: "archived-plaquenil",
    name: "Плаквенил",
    substance: "hydroxychloroquine",
    substanceLabel: "Гидроксихлорохин",
    archived: true,
    archivedAt: "2026-08-01T10:00:00.000Z"
  }
]);
const medicationDedupe = context.dedupeCurrentMedicationProfile();
assert.strictEqual(medicationDedupe.removed, 1, "active medication duplicates should be collapsed");
assert.strictEqual(
  context.currentMedications().filter((item) => item.substance === "hydroxychloroquine" && !item.archived).length,
  1,
  "only one active duplicate should remain"
);
assert.strictEqual(
  context.currentMedications().find((item) => item.substance === "hydroxychloroquine" && !item.archived).lastLoadedAt,
  "2026-09-09T10:00:00.000Z",
  "collapsed duplicate should keep the latest loaded timestamp"
);
assert.strictEqual(
  context.currentMedications().filter((item) => item.substance === "hydroxychloroquine" && item.archived).length,
  1,
  "archived medication courses should not be collapsed with active medications"
);
context.saveCurrentMedications([]);

context.saveCurrentMedications([
  {
    id: "old-doctor-omeprazole",
    name: "Омез",
    substance: "omeprazole",
    substanceLabel: "Омепразол",
    sourceName: "doctor conclusion",
    needsConfirmation: false
  },
  {
    id: "old-doctor-ganaton",
    name: "Ганатон",
    substance: "itopride",
    substanceLabel: "Итоприд",
    sourceName: "doctor conclusion",
    needsConfirmation: false
  }
]);
context.document.querySelector("#doctorText").value = gastroenterologistProtocol;
context.document.querySelector("#parseDoctorText").onclick();
const storedBeforeReview = context.currentMedications();
assert.ok(storedBeforeReview.some((item) => item.name === "Омез"), "re-parsing must not delete existing medications");
assert.strictEqual(storedBeforeReview.find((item) => item.name === "Ганатон").dose, undefined, "re-parsing must not change existing doses");
context.saveCurrentMedications([]);

context.document.querySelector("#patientData").value = `
CYP2C19 *2/*2
SLCO1B1 rs4149056 TC
`;
context.document.querySelector("#labText").value = "Дата анализа: 25.03.2026\nЛПНП 2.6 ммоль/л";
context.document.querySelector("#parseLabText").onclick();

const signals = context.doctorConclusionSignals(parsed);
assert.ok(signals.some((item) => item.title === "Диагноз и ЛПНП"), "LDL diagnosis signal should exist");
assert.ok(signals.some((item) => item.title === "Клопидогрел + CYP2C19"), "doctor medication PGx signal should exist");
assert.ok(signals.some((item) => item.title === "Липидный диагноз и PGx статинов"), "diagnosis PGx context should exist");

context.document.querySelector("#doctorText").value = conclusion;
context.document.querySelector("#parseDoctorText").onclick();
assert.strictEqual(context.currentMedications().length, 0, "parsing should wait for user confirmation before syncing medications");
assert.match(context.document.querySelector("#doctorSummary").innerHTML, /Ожидает подтверждения/, "doctor summary should mark unconfirmed recognition as pending");
assert.match(context.document.querySelector("#doctorReviewPreview").innerHTML, /Ждут проверки/);

context.document.querySelector("#addDoctorMedications").onclick();
assert.strictEqual(context.currentMedications().length, 0, "unfinished review must not sync medications");
for (const item of parsed.diagnoses) context.confirmDoctorReviewItem("diagnosis", context.doctorDiagnosisKey(item));
for (const item of parsed.medications) context.confirmDoctorReviewItem("medication", context.doctorMedicationReviewKey(item));
assert.strictEqual(context.currentMedications().length, 0, "row confirmations must not sync medications");
assert.strictEqual(context.currentDoctorConclusion().reviewStatus, "pending", "all rows confirmed is still a draft");
context.document.querySelector("#addDoctorMedications").onclick();
const syncedMedications = context.currentMedications();
assert.ok(syncedMedications.some((item) => item.name === "Розувастатин"), "doctor medications should sync to medication profile");
assert.ok(syncedMedications.every((item) => item.doctorConclusionId), "synced doctor medications should keep conclusion provenance");
assert.ok(syncedMedications.every((item) => !item.needsConfirmation), "confirmed doctor medications should not require a second confirmation");
assert.ok(syncedMedications.every((item) => item.recognitionStatus === "confirmed"), "confirmed doctor medications should carry confirmed recognition status");
assert.match(context.document.querySelector("#doctorSummary").innerHTML, /Распознавание подтверждено/, "doctor summary should reflect confirmation");
assert.match(context.document.querySelector("#doctorSignals").innerHTML, /Что добавить для полной картины/, "confirmed conclusion should guide context gathering");
assert.match(context.document.querySelector("#doctorSignals").innerHTML, /Свежие анализы/, "context checklist should mention lab context");
assert.match(context.document.querySelector("#doctorSignals").innerHTML, /Генетика/, "context checklist should mention genetic context");

context.document.querySelector("#parseDoctorText").onclick();
const dedupedMedications = context.currentMedications();
assert.strictEqual(dedupedMedications.length, syncedMedications.length, "re-parsing should not duplicate synced medications");

context.document.querySelector("#doctorText").value = reviewDemo;
context.document.querySelector("#parseDoctorText").onclick();
const draft = context.currentDoctorConclusion().parsed;
const pantoprazole = draft.medications[0];
const pantoprazoleKey = context.doctorMedicationReviewKey(pantoprazole);
pantoprazole.dose = "40 мг, 1 раз в день";
context.confirmDoctorReviewItem("medication", pantoprazoleKey);
context.openDoctorItemEditor("medication", pantoprazoleKey);
assert.match(context.document.querySelector("#doctorItemSource").textContent, /20 мг/);
context.document.querySelector("#doctorItemDose").value = "20 мг, 1 раз в день";
context.saveDoctorItemEdit();
assert.strictEqual(context.isDoctorReviewItemAccepted(context.currentDoctorConclusion(), "medication", pantoprazoleKey), false);
assert.strictEqual(context.currentDoctorConclusion().parsed.medications[0].sourceLine, pantoprazole.sourceLine);
assert.strictEqual(context.currentDoctorConclusion().parsed.medications[0].dose, "20 мг, 1 раз в день");
context.setDoctorQuestionDecision(0, "skipped");
assert.match(context.document.querySelector("#doctorParsed").innerHTML, /Отменить пропуск/);
context.setDoctorQuestionDecision(0, "");
context.setDoctorQuestionDecision(0, "added");
for (const item of draft.diagnoses) context.confirmDoctorReviewItem("diagnosis", context.doctorDiagnosisKey(item));
for (const item of draft.medications) context.confirmDoctorReviewItem("medication", context.doctorMedicationReviewKey(item));
assert.strictEqual(context.currentMedications().length, syncedMedications.length);
assert.match(context.document.querySelector("#doctorReviewPreview").innerHTML, /20 мг.*В список вопросов врачу/s);
context.document.querySelector("#addDoctorMedications").onclick();
assert.strictEqual(context.currentMedications().length, syncedMedications.length + 2);
assert.ok(context.currentMedications().some(item => item.substance === "pantoprazole" && item.dose.startsWith("20 мг")));
assert.ok(context.currentMedications().some(item => item.substance === "sodium-alginate" && item.dose.startsWith("после еды")));
assert.ok(!context.currentMedications().some(item => item.substance === "famotidine"));
assert.match(context.document.querySelector("#doctorParsed").innerHTML, /Уточнить у врача.*фамотидин/s);

context.document.querySelector("#deleteDoctorConclusion").onclick();
assert.strictEqual(context.currentDoctorConclusion().text, "", "doctor conclusion should be deleted");
assert.strictEqual(context.currentDoctorConclusion().parsed.medications.length, 0, "deleted conclusion should have no draft medications");

console.log("doctor conclusion tests passed");
