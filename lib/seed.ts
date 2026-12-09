import { firstSentence } from "./tree";
import type { ClaimType, Source, Verdict } from "./types";
import { addSpeaker, createSession, persistOp } from "./db";

export const DEMO_ID = "demo";

const S = (title: string, url: string, snippet?: string): Source => ({ title, url, snippet });

type C = [sp: "A" | "B", quote: string, text: string, type: ClaimType, cw: number, verdict: Verdict, conf: number | null, reasoning: string, sources: Source[]];

interface T {
  title: string;
  summary: string;
  intro: [sp: "A" | "B", text: string];
  aspects: { title: string; summary: string; claims: C[] }[];
}

const DESTATIS = S("Statistisches Bundesamt (Destatis)", "https://www.destatis.de");
const UBA = S("Umweltbundesamt", "https://www.umweltbundesamt.de");
const EUROSTAT = S("Eurostat", "https://ec.europa.eu/eurostat");
const BNETZA = S("Bundesnetzagentur – SMARD", "https://www.smard.de");
const BDEW = S("BDEW Strompreisanalyse", "https://www.bdew.de");
const IMF = S("Internationaler Währungsfonds (IWF)", "https://www.imf.org");
const IEA = S("Internationale Energieagentur (IEA)", "https://www.iea.org");
const DB = S("Deutsche Bahn – Pünktlichkeitswerte", "https://www.deutschebahn.com");
const DRV = S("Deutsche Rentenversicherung", "https://www.deutsche-rentenversicherung.de");
const EU = S("EUR-Lex – Verordnung (EU) 2024/1689 (AI Act)", "https://eur-lex.europa.eu");
const BMWSB = S("Bundesministerium für Wohnen, Stadtentwicklung und Bauwesen", "https://www.bmwsb.bund.de");
const VDV = S("Verband Deutscher Verkehrsunternehmen (VDV)", "https://www.vdv.de");

const DATA: T[] = [
  {
    title: "Energie & Strompreise",
    summary: "Strompreise im Vergleich, die Folgen des Atomausstiegs und der Ausbau der Erneuerbaren.",
    intro: ["A", "Wir starten heute mit Energie, weil uns dazu richtig viele Zuschriften erreicht haben."],
    aspects: [
      {
        title: "Strompreise im Vergleich",
        summary: "Wie teuer ist Strom in Deutschland wirklich, und woraus setzt sich der Preis zusammen?",
        claims: [
          ["B", "Wir haben ja inzwischen die höchsten Strompreise der Welt, das muss man einfach mal sagen.", "Deutschland hat die höchsten Strompreise der Welt.", "statistic", 0.92, "misleading", 0.8,
            "Für Haushalte liegt Deutschland seit Jahren in der EU-Spitzengruppe. Je nach Jahr und Umrechnung (Euro vs. Kaufkraft) liegen aber andere Länder vorn, und weltweite Vergleiche sind lückenhaft. ‚Höchste der Welt‘ ist so nicht belegbar.",
            [{ ...EUROSTAT, snippet: "Strompreise für Haushalte, halbjährliche Daten" }, BDEW]],
          ["A", "Und fast die Hälfte davon sind ja Steuern und Abgaben.", "Fast die Hälfte des Strompreises besteht aus Steuern, Abgaben und Umlagen.", "statistic", 0.85, "partly", 0.7,
            "Seit dem Wegfall der EEG-Umlage 2022 liegt der Anteil von Steuern, Abgaben und Umlagen eher bei rund einem Viertel bis einem Drittel. Zählt man die Netzentgelte dazu, kommt man auf etwa die Hälfte.",
            [BDEW]],
        ],
      },
      {
        title: "Atomausstieg",
        summary: "Abschaltung der letzten Kraftwerke und die Folgen für Import und Export.",
        claims: [
          ["A", "Im April 2023 sind ja die letzten drei Atomkraftwerke vom Netz gegangen.", "Die letzten drei deutschen AKW gingen im April 2023 vom Netz.", "historical", 0.7, "true", 0.98,
            "Isar 2, Emsland und Neckarwestheim 2 wurden am 15. April 2023 abgeschaltet.", [S("Bundesamt für die Sicherheit der nuklearen Entsorgung", "https://www.base.bund.de")]],
          ["B", "Seitdem importieren wir mehr Strom, als wir exportieren.", "Seit dem Atomausstieg importiert Deutschland mehr Strom, als es exportiert.", "statistic", 0.8, "true", 0.85,
            "Deutschland war 2023 und 2024 Netto-Stromimporteur. Ursächlich ist laut Bundesnetzagentur vor allem günstiger Strom aus dem Ausland im europäischen Strommarkt, nicht ein Mangel an Kraftwerken.",
            [BNETZA]],
          ["B", "Ohne Atomkraft wird das hier nie wieder bezahlbar.", "Ohne Atomkraft wird Strom nie wieder bezahlbar.", "forecast", 0.2, "not_checkable", null, "Prognose/Meinung – nicht faktisch überprüfbar.", []],
        ],
      },
      {
        title: "Ausbau der Erneuerbaren",
        summary: "Anteil von Wind und Sonne am Strommix.",
        claims: [
          ["A", "Erneuerbare haben 2023 zum ersten Mal mehr als die Hälfte des Stroms geliefert.", "Erneuerbare deckten 2023 mehr als die Hälfte des Bruttostromverbrauchs.", "statistic", 0.8, "true", 0.9,
            "Laut UBA/AGEE-Stat lag der Anteil 2023 bei rund 52 % des Bruttostromverbrauchs.", [UBA]],
          ["A", "Wind ist mittlerweile die wichtigste Stromquelle überhaupt.", "Windkraft ist die wichtigste Stromquelle in Deutschland.", "statistic", 0.75, "true", 0.85,
            "Windenergie (an Land und auf See) war 2023 und 2024 der größte Einzelposten der Nettostromerzeugung.", [BNETZA, DESTATIS]],
        ],
      },
    ],
  },
  {
    title: "Wohnen & Mieten",
    summary: "Mietentwicklung, verfehlte Neubauziele und die Wirkung der Mietpreisbremse.",
    intro: ["B", "Gut, dann wechseln wir mal zum Wohnen, das ist ja das andere Dauerthema."],
    aspects: [
      {
        title: "Mietentwicklung",
        summary: "Wie stark sind Mieten gestiegen, und wie steht Deutschland beim Wohneigentum da?",
        claims: [
          ["B", "In Berlin haben sich die Angebotsmieten in zehn Jahren verdoppelt.", "Die Angebotsmieten in Berlin haben sich in zehn Jahren verdoppelt.", "statistic", 0.8, "partly", 0.6,
            "Je nach Datenquelle und Zeitraum stiegen die Angebotsmieten in Berlin seit Mitte der 2010er-Jahre um 70 bis über 100 %. Die Verdopplung trifft nur bei einigen Auswertungen und Wohnungssegmenten zu.",
            [S("Wohnungsmarktbericht Berlin (IBB)", "https://www.ibb.de")]],
          ["A", "Und wir haben ja die niedrigste Wohneigentumsquote in der EU.", "Deutschland hat die niedrigste Wohneigentumsquote in der EU.", "statistic", 0.7, "true", 0.75,
            "Laut Eurostat liegt Deutschland mit knapp unter 50 % am unteren Ende der EU-Staaten, zuletzt auf dem letzten Platz.", [EUROSTAT]],
        ],
      },
      {
        title: "Neubau",
        summary: "Das 400.000-Wohnungen-Ziel und der Einbruch bei den Baugenehmigungen.",
        claims: [
          ["A", "Das Ziel von 400.000 Wohnungen im Jahr wurde krachend verfehlt.", "Das Ziel von 400.000 neuen Wohnungen pro Jahr wurde 2023 deutlich verfehlt.", "statistic", 0.8, "true", 0.95,
            "2023 wurden rund 294.000 Wohnungen fertiggestellt.", [DESTATIS, BMWSB]],
          ["B", "Die Baugenehmigungen sind um ein Viertel eingebrochen.", "Die Baugenehmigungen sind 2023 um rund ein Viertel eingebrochen.", "statistic", 0.75, "true", 0.9,
            "Destatis meldete für 2023 einen Rückgang der genehmigten Wohnungen um gut 26 % gegenüber dem Vorjahr.", [DESTATIS]],
          ["B", "Und es wird ja auch einfach zu wenig gebaut, weil die Bürokratie alles blockiert.", "Bürokratie ist der Hauptgrund für den Rückgang beim Wohnungsbau.", "opinion", 0.35, "unchecked", null, "", []],
        ],
      },
      {
        title: "Mietpreisbremse",
        summary: "Geltungsbereich und Wirkung der Mietpreisbremse.",
        claims: [
          ["A", "Die Mietpreisbremse gilt ja bundesweit.", "Die Mietpreisbremse gilt bundesweit.", "legal", 0.85, "false", 0.95,
            "Die Mietpreisbremse gilt nur in Gebieten mit angespanntem Wohnungsmarkt, die die Länder per Verordnung festlegen.", [S("Bundesministerium der Justiz", "https://www.bmj.de")]],
          ["B", "Aber ehrlich: Die Mietpreisbremse bringt doch gar nichts.", "Die Mietpreisbremse bringt nichts.", "opinion", 0.3, "not_checkable", null, "Wertung – nicht faktisch überprüfbar. Studien kommen zu gemischten Ergebnissen.", []],
        ],
      },
    ],
  },
  {
    title: "KI & Arbeitsmarkt",
    summary: "Auswirkungen von KI auf Jobs, Regulierung durch den AI Act und der Energiebedarf von Rechenzentren.",
    intro: ["A", "Drittes Thema: künstliche Intelligenz. Jonas, du hast da einiges gelesen."],
    aspects: [
      {
        title: "Jobs und Automatisierung",
        summary: "Wie viele Jobs sind betroffen?",
        claims: [
          ["B", "Der IWF sagt, dass vierzig Prozent aller Jobs weltweit von KI betroffen sind.", "Laut IWF sind rund 40 % aller Jobs weltweit von KI betroffen.", "quote", 0.85, "true", 0.9,
            "Eine IWF-Analyse vom Januar 2024 schätzt, dass knapp 40 % der Beschäftigung weltweit KI ‚ausgesetzt‘ ist, in Industrieländern rund 60 %. ‚Betroffen‘ heißt dabei nicht ‚ersetzt‘.", [IMF]],
          ["B", "In zehn Jahren ist die Hälfte aller Bürojobs weg.", "In zehn Jahren wird KI die Hälfte aller Bürojobs ersetzen.", "forecast", 0.3, "not_checkable", null, "Prognose – nicht überprüfbar.", []],
        ],
      },
      {
        title: "Regulierung (AI Act)",
        summary: "Was der europäische AI Act regelt und was nicht.",
        claims: [
          ["A", "Der AI Act ist ja seit August 2024 in Kraft.", "Der AI Act der EU ist seit August 2024 in Kraft.", "legal", 0.7, "true", 0.95,
            "Die Verordnung trat am 1. August 2024 in Kraft; die Pflichten gelten gestaffelt ab 2025 bis 2027.", [EU]],
          ["B", "Und der verbietet Gesichtserkennung komplett.", "Der AI Act verbietet Gesichtserkennung komplett.", "legal", 0.8, "misleading", 0.85,
            "Verboten ist u. a. biometrische Echtzeit-Fernidentifizierung im öffentlichen Raum zu Strafverfolgungszwecken, allerdings mit Ausnahmen. Andere Formen der Gesichtserkennung sind reguliert, nicht verboten.", [EU]],
        ],
      },
      {
        title: "Energiebedarf von Rechenzentren",
        summary: "Wie viel Strom verbraucht KI?",
        claims: [
          ["B", "Rechenzentren verbrauchen weltweit schon mehr Strom als ganz Deutschland.", "Rechenzentren verbrauchen weltweit mehr Strom als Deutschland.", "statistic", 0.85, "misleading", 0.65,
            "Die IEA schätzt den Verbrauch von Rechenzentren 2024 auf rund 415 TWh; Deutschlands Stromverbrauch lag etwa in derselben Größenordnung, aber leicht darüber. Die Aussage ist knapp, aber derzeit nicht korrekt.", [IEA, BNETZA]],
          ["A", "Eine ChatGPT-Anfrage braucht zehnmal so viel Energie wie eine Google-Suche.", "Eine ChatGPT-Anfrage braucht zehnmal so viel Energie wie eine Google-Suche.", "statistic", 0.7, "unsupported", 0.5,
            "Die oft zitierte Zahl stammt aus groben Schätzungen von 2023. Neuere Messungen und Herstellerangaben liegen teils deutlich darunter; eine belastbare Quelle fehlt.", [IEA]],
          ["A", "Die großen Tech-Firmen bauen deshalb jetzt eigene Atomkraftwerke.", "Große Tech-Konzerne bauen eigene Atomkraftwerke für Rechenzentren.", "statistic", 0.6, "pending", null, "", []],
        ],
      },
    ],
  },
  {
    title: "Verkehr",
    summary: "Deutschlandticket, Pünktlichkeit der Bahn und das Tempolimit.",
    intro: ["B", "Dann noch kurz zum Verkehr, da gab es ja auch einiges an Neuigkeiten."],
    aspects: [
      {
        title: "Deutschlandticket",
        summary: "Preis und Nutzung.",
        claims: [
          ["B", "Das Deutschlandticket kostet seit diesem Jahr 58 Euro.", "Das Deutschlandticket kostet seit 2025 58 Euro.", "statistic", 0.6, "true", 0.95, "Der Preis stieg zum 1. Januar 2025 von 49 auf 58 Euro.", [VDV]],
          ["A", "Und das nutzen über dreizehn Millionen Menschen.", "Über 13 Millionen Menschen nutzen das Deutschlandticket.", "statistic", 0.65, "true", 0.75, "Der VDV meldete 2024/2025 rund 13 bis 14 Millionen Abonnements.", [VDV]],
        ],
      },
      {
        title: "Bahn",
        summary: "Pünktlichkeit und Schienennetz.",
        claims: [
          ["A", "Im Fernverkehr ist die Bahn nur noch zu zwei Dritteln pünktlich.", "Die DB war 2023 im Fernverkehr nur zu rund zwei Dritteln pünktlich.", "statistic", 0.8, "true", 0.9,
            "2023 lag die Pünktlichkeit im Fernverkehr bei 64 %, 2024 bei rund 62,5 % (pünktlich = weniger als 6 Minuten Verspätung).", [DB]],
          ["B", "Das Schienennetz ist in den letzten dreißig Jahren um ein Drittel geschrumpft.", "Das Schienennetz ist in 30 Jahren um ein Drittel geschrumpft.", "statistic", 0.75, "partly", 0.65,
            "Das Netz der DB schrumpfte seit 1994 von rund 41.000 auf gut 33.000 Kilometer, also um etwa ein Fünftel, nicht um ein Drittel.", [S("Allianz pro Schiene", "https://www.allianz-pro-schiene.de")]],
        ],
      },
      {
        title: "Tempolimit",
        summary: "Internationaler Vergleich und Klimaeffekt.",
        claims: [
          ["A", "Wir sind das einzige EU-Land ohne Tempolimit auf der Autobahn.", "Deutschland ist das einzige EU-Land ohne generelles Tempolimit auf Autobahnen.", "legal", 0.8, "true", 0.95, "Alle anderen EU-Staaten haben ein generelles Tempolimit auf Autobahnen.", [UBA]],
          ["B", "Tempo 120 würde fast sieben Millionen Tonnen CO2 im Jahr sparen.", "Ein Tempolimit von 120 km/h würde jährlich etwa 6,7 Mio. Tonnen CO₂ einsparen.", "scientific", 0.8, "true", 0.8,
            "Das UBA schätzte 2023 die Einsparung durch Tempo 120 auf Autobahnen und 80 auf Außerortsstraßen auf 6,7 Mio. Tonnen CO₂-Äquivalente pro Jahr.", [UBA]],
        ],
      },
    ],
  },
  {
    title: "Rente",
    summary: "Demografie, Finanzierung und Rentenniveau.",
    intro: ["A", "Und zum Schluss noch die Rente, weil die Reform ja gerade wieder diskutiert wird."],
    aspects: [
      {
        title: "Demografie",
        summary: "Verhältnis von Beitragszahlenden zu Rentnern.",
        claims: [
          ["A", "Auf einen Rentner kommen heute nur noch zwei Beitragszahler.", "Auf einen Rentner kommen heute nur noch etwa zwei Beitragszahler.", "statistic", 0.8, "true", 0.75,
            "Das Verhältnis liegt laut Rentenversicherung bei etwa 2 zu 1; in den 1960er-Jahren waren es noch rund 6 zu 1.", [DRV]],
          ["B", "Und die Babyboomer gehen jetzt alle in den nächsten zehn Jahren in Rente.", "Die Babyboomer gehen in den nächsten zehn Jahren in Rente.", "statistic", 0.55, "unchecked", null, "", []],
        ],
      },
      {
        title: "Finanzierung",
        summary: "Bundeszuschuss und Rentenniveau.",
        claims: [
          ["B", "Der Zuschuss zur Rente ist der größte Posten im Bundeshaushalt.", "Der Bundeszuschuss zur Rentenversicherung ist der größte Posten im Bundeshaushalt.", "statistic", 0.8, "true", 0.85,
            "Die Leistungen an die Rentenversicherung von über 100 Mrd. Euro sind der größte Einzelposten im Etat des Arbeitsministeriums, des größten Einzelplans.", [S("Bundesfinanzministerium", "https://www.bundesfinanzministerium.de")]],
          ["A", "Das Rentenniveau liegt bei 48 Prozent.", "Das Rentenniveau liegt bei 48 Prozent.", "statistic", 0.7, "true", 0.9, "Das Sicherungsniveau vor Steuern liegt bei rund 48 %; die ‚Haltelinie‘ sichert diesen Wert gesetzlich ab.", [DRV]],
          ["B", "Die Rente mit 63 nutzt doch fast jeder.", "Fast alle nutzen die ‚Rente mit 63‘.", "statistic", 0.75, "false", 0.85,
            "Die abschlagsfreie Rente für besonders langjährig Versicherte macht etwa ein Viertel der neuen Altersrenten aus. ‚Fast jeder‘ ist falsch.", [DRV]],
        ],
      },
    ],
  },
];

const FILLER: [sp: "A" | "B", text: string][] = [
  ["A", "Okay, das lassen wir mal so stehen."],
  ["B", "Ja, da kann man sicher drüber streiten."],
  ["A", "Interessant, das wusste ich so gar nicht."],
  ["B", "Wir verlinken das auch in den Shownotes."],
];

function dur(text: string) {
  return Math.max(4, Math.round(text.split(/\s+/).length / 2.4));
}

export function seedDemo(id = DEMO_ID) {
  createSession({
    id,
    title: "Demo: Zwei am Mikro – Folge 112",
    source: "demo",
    sourceUrl: null,
    audioUrl: null,
    contextNotes: "",
    contextDossier: "",
    contextStatus: "",
    throttle: "",
    summary:
      "Lena und Jonas sprechen über Strompreise und Energiewende, die Lage am Wohnungsmarkt, KI und Arbeit, Verkehrspolitik und die Rente. Viele Zahlen stimmen, einige Aussagen sind zugespitzt oder irreführend – besonders bei Strompreisen, Gesichtserkennung und der ‚Rente mit 63‘.",
    status: "done",
    createdAt: new Date().toISOString(),
    mode: "complete",
    progress: "",
    costUsd: 0,
    analyzedUntil: 0,
  });
  addSpeaker(id, { id: `${id}_spA`, label: "Sprecher A", name: "Lena", color: 0 });
  addSpeaker(id, { id: `${id}_spB`, label: "Sprecher B", name: "Jonas", color: 1 });
  const sp = (x: "A" | "B") => `${id}_sp${x}`;

  let t = 12;
  let segN = 0;
  let claimN = 0;
  const seg = (who: "A" | "B", text: string) => {
    const sid = `${id}_seg${segN++}`;
    const d = dur(text);
    persistOp(id, { type: "add_segment", segment: { id: sid, speakerId: sp(who), start: t, end: t + d, text } });
    const start = t;
    t += d + 2;
    return { sid, start };
  };

  seg("A", "Hallo und herzlich willkommen zu Zwei am Mikro, Folge 112. Ich bin Lena.");
  seg("B", "Und ich bin Jonas. Wir haben heute ein volles Programm.");

  DATA.forEach((topic, ti) => {
    const topicId = `${id}_t${ti}`;
    persistOp(id, { type: "add_topic", topic: { id: topicId, title: topic.title, summary: topic.summary, position: ti } });
    t += 20;
    seg(...topic.intro);
    topic.aspects.forEach((asp, ai) => {
      const aspectId = `${id}_t${ti}a${ai}`;
      persistOp(id, { type: "add_aspect", aspect: { id: aspectId, topicId, title: asp.title, summary: asp.summary, position: ai } });
      asp.claims.forEach(([who, quote, text, type, cw, verdict, conf, reasoning, sources], ci) => {
        t += 15 + ((ti * 7 + ai * 3 + ci * 11) % 40);
        const { sid, start } = seg(who, quote);
        persistOp(id, {
          type: "add_claim",
          claim: {
            id: `${id}_c${claimN}`,
            aspectId,
            text,
            quote,
            speakerId: sp(who),
            start,
            segmentId: sid,
            type,
            checkworthiness: cw,
            verdict,
            confidence: conf,
            reasoning,
            finding: firstSentence(reasoning),
            sources,
            checkedAt: ["unchecked", "pending", "not_checkable"].includes(verdict) ? null : new Date().toISOString(),
            position: claimN++,
          },
        });
        if ((ci + ai) % 2 === 1) seg(...FILLER[(claimN + ti) % FILLER.length]);
      });
    });
  });
  seg("A", "Das war's für heute. Danke fürs Zuhören!");
}
