// Szablony asortymentu centrum dystrybucyjnego FMCG.
// SKU powstaje z połączenia: rodzaj produktu × wariant × marka × opakowanie,
// np. "Sok jabłkowy Sadowit 1 l". Marki są wymyślone.
// Parametry kartonów są przybliżone, ale w realnych proporcjach.

import type { SkuCategory } from '../model/types';

/** Opakowanie: [etykieta, sztuk w kartonie, waga kartonu kg, wysokość kartonu cm, kartonów na warstwie]. */
export type PackSpec = [label: string, units: number, cartonKg: number, cartonCm: number, perLayer: number];

export interface ProductTemplate {
  name: string;
  variants: string[];
  packs: PackSpec[];
  shelfLifeDays: number;
}

export interface CategorySpec {
  category: SkuCategory;
  label: string;
  share: number; // udział w liczbie SKU
  /** Jak bardzo SKU tej kategorii ciążą ku szybkiej rotacji (napoje rotują paletami, kosmetyki kartonami). */
  demandWeight: number;
  hazardous: boolean;
  brands: string[];
  products: ProductTemplate[];
}

export const CATEGORIES: CategorySpec[] = [
  {
    category: 'beverages',
    label: 'Napoje',
    share: 0.22,
    demandWeight: 4,
    hazardous: false,
    brands: [
      'Zdrojanka', 'Sadowit', 'Bąbelek', 'Rześka', 'Mazowiecki Zdrój', 'Kryształowa', 'Polna Rosa', 'Orzeźwia',
      'Wiślanka', 'Górski Potok', 'Sadownik', 'Cytrusowo', 'Chłodny Zdrój', 'Kropla Rosy', 'Jabłonka', 'Podlaski Sad',
    ],
    products: [
      {
        name: 'Woda mineralna',
        variants: ['niegazowana', 'gazowana', 'lekko gazowana'],
        packs: [['0,5 l', 12, 6.3, 22, 14], ['1,5 l', 6, 9.3, 33, 12], ['5 l', 2, 10.2, 32, 10]],
        shelfLifeDays: 365,
      },
      {
        name: 'Sok',
        variants: ['jabłkowy', 'pomarańczowy', 'multiwitamina', 'grejpfrutowy', 'wiśniowy'],
        packs: [['1 l', 6, 6.4, 25, 15], ['0,3 l', 24, 8.5, 13, 12]],
        shelfLifeDays: 270,
      },
      {
        name: 'Napój gazowany',
        variants: ['cola', 'pomarańczowy', 'cytrynowy', 'cola zero'],
        packs: [['0,33 l puszka', 24, 8.4, 12, 12], ['0,5 l', 12, 6.5, 22, 14], ['1,5 l', 6, 9.4, 33, 12]],
        shelfLifeDays: 180,
      },
      {
        name: 'Piwo jasne',
        variants: ['pełne', 'niepasteryzowane', 'bezalkoholowe'],
        packs: [['0,5 l puszka', 24, 12.6, 17, 10], ['0,5 l butelka', 20, 15.5, 26, 8]],
        shelfLifeDays: 180,
      },
      { name: 'Mleko UHT', variants: ['3,2%', '2%', '0,5%'], packs: [['1 l', 12, 12.4, 25, 8]], shelfLifeDays: 120 },
      { name: 'Herbata mrożona', variants: ['brzoskwiniowa', 'cytrynowa'], packs: [['1,5 l', 6, 9.3, 33, 12]], shelfLifeDays: 270 },
    ],
  },
  {
    category: 'dry',
    label: 'Spożywka sucha',
    share: 0.42,
    demandWeight: 1.5,
    hazardous: false,
    brands: [
      'Złoty Kłos', 'Babunia', 'Kraina Smaku', 'Spiżarnia', 'Młynek', 'Domowe Smaki', 'Sadyba', 'Zbożowe Pole',
      'Pyszna Chwila', 'Kuchnia Mamy', 'Złota Łyżka', 'Mazurski Młyn', 'Pod Lipą', 'Smakosz', 'Wiejska Chata',
      'Słoneczny Kłos', 'Dobry Wybór', 'Codziennik',
    ],
    products: [
      {
        name: 'Makaron',
        variants: ['spaghetti', 'penne', 'świderki', 'kokardki', 'nitki'],
        packs: [['500 g', 12, 6.2, 20, 12], ['1 kg', 10, 10.3, 26, 10]],
        shelfLifeDays: 720,
      },
      {
        name: 'Ryż',
        variants: ['biały', 'basmati', 'brązowy', 'jaśminowy'],
        packs: [['1 kg', 10, 10.2, 18, 10], ['4 × 100 g', 16, 6.6, 22, 12]],
        shelfLifeDays: 540,
      },
      { name: 'Mąka', variants: ['pszenna typ 450', 'pszenna typ 750', 'żytnia'], packs: [['1 kg', 10, 10.2, 22, 10]], shelfLifeDays: 365 },
      { name: 'Cukier', variants: ['biały', 'trzcinowy'], packs: [['1 kg', 10, 10.1, 18, 10]], shelfLifeDays: 1000 },
      {
        name: 'Kasza',
        variants: ['gryczana', 'jęczmienna', 'jaglana', 'kuskus'],
        packs: [['4 × 100 g', 16, 6.7, 22, 12], ['1 kg', 10, 10.2, 18, 10]],
        shelfLifeDays: 450,
      },
      {
        name: 'Płatki śniadaniowe',
        variants: ['kukurydziane', 'owsiane', 'czekoladowe', 'miodowe'],
        packs: [['500 g', 10, 5.3, 30, 10]],
        shelfLifeDays: 270,
      },
      {
        name: 'Kawa',
        variants: ['mielona', 'ziarnista', 'rozpuszczalna'],
        packs: [['250 g', 12, 3.2, 18, 16], ['1 kg', 6, 6.3, 26, 12]],
        shelfLifeDays: 365,
      },
      { name: 'Herbata czarna', variants: ['ekspresowa', 'liściasta', 'z cytryną'], packs: [['100 torebek', 12, 2.8, 24, 14]], shelfLifeDays: 730 },
      {
        name: 'Olej',
        variants: ['rzepakowy', 'słonecznikowy', 'z pestek winogron'],
        packs: [['1 l', 12, 11.5, 31, 8], ['3 l', 4, 11.8, 32, 8]],
        shelfLifeDays: 450,
      },
      {
        name: 'Konserwa',
        variants: ['groszek', 'kukurydza', 'fasola czerwona', 'pomidory krojone'],
        packs: [['400 g', 12, 5.6, 12, 14]],
        shelfLifeDays: 1095,
      },
      { name: 'Dżem', variants: ['truskawkowy', 'wiśniowy', 'brzoskwiniowy'], packs: [['280 g', 8, 3.5, 10, 16]], shelfLifeDays: 365 },
      { name: 'Czekolada', variants: ['mleczna', 'gorzka', 'z orzechami', 'biała'], packs: [['100 g', 20, 2.3, 12, 20]], shelfLifeDays: 300 },
      { name: 'Ciastka', variants: ['maślane', 'zbożowe', 'z kremem', 'owsiane'], packs: [['200 g', 16, 3.6, 22, 12]], shelfLifeDays: 240 },
      { name: 'Chipsy', variants: ['solone', 'paprykowe', 'cebulowe', 'zielona cebulka'], packs: [['150 g', 12, 2.0, 38, 8]], shelfLifeDays: 120 },
      { name: 'Ketchup', variants: ['łagodny', 'pikantny'], packs: [['480 g', 12, 6.4, 22, 14]], shelfLifeDays: 365 },
    ],
  },
  {
    category: 'chemistry',
    label: 'Chemia',
    share: 0.07,
    demandWeight: 1,
    hazardous: true,
    brands: [
      'Czystex', 'Lśnik', 'Domowit', 'Blask Plus', 'Bieluś', 'Pianka', 'Świeżość Domu', 'Lazurek', 'Iskra', 'Czysty Kąt',
      'Piorunek', 'Domowy Ład', 'Klarowit', 'Błyszcz', 'Perlit', 'Moc Czystości',
    ],
    products: [
      { name: 'Proszek do prania', variants: ['do bieli', 'do koloru'], packs: [['3 kg', 4, 12.4, 32, 8]], shelfLifeDays: 1095 },
      { name: 'Płyn do prania', variants: ['do bieli', 'do koloru', 'do czerni'], packs: [['2 l', 6, 12.8, 30, 8]], shelfLifeDays: 1095 },
      { name: 'Płyn do naczyń', variants: ['cytrynowy', 'miętowy', 'balsam'], packs: [['1 l', 12, 12.6, 25, 8]], shelfLifeDays: 1095 },
      { name: 'Żel do WC', variants: ['morski', 'sosnowy', 'cytrynowy'], packs: [['750 ml', 12, 9.8, 28, 8]], shelfLifeDays: 1095 },
      { name: 'Płyn uniwersalny', variants: ['lawendowy', 'cytrusowy', 'sosnowy'], packs: [['1 l', 12, 12.4, 27, 8]], shelfLifeDays: 1095 },
    ],
  },
  {
    category: 'aerosols',
    label: 'Aerozole',
    share: 0.03,
    demandWeight: 0.5,
    hazardous: true,
    brands: [
      'Świeżo', 'Aurelia', 'Mgiełka Lux', 'Bryza Pro', 'Zefirek', 'Lekki Wiatr', 'Wonny', 'Elegancja', 'Sport Max',
      'Nocna Róża', 'Orzeźwik', 'Pachnidełko',
    ],
    products: [
      { name: 'Dezodorant', variants: ['męski', 'damski', 'sport'], packs: [['150 ml', 12, 1.9, 15, 20]], shelfLifeDays: 1095 },
      { name: 'Odświeżacz powietrza', variants: ['lawenda', 'cytrus', 'bryza'], packs: [['300 ml', 12, 3.4, 22, 16]], shelfLifeDays: 1095 },
      { name: 'Lakier do włosów', variants: ['mocny', 'extra mocny'], packs: [['250 ml', 12, 3.2, 22, 16]], shelfLifeDays: 1095 },
    ],
  },
  {
    category: 'paper',
    label: 'Papier',
    share: 0.04,
    demandWeight: 2,
    hazardous: false,
    brands: [
      'Puszek', 'Miękka Chmurka', 'Mięciutki', 'Śnieżny', 'Delikatek', 'Aksamitek', 'Obłoczek', 'Lekkie Piórko',
      'Kłębuszek', 'Polarny', 'Sowa', 'Bielinek',
    ],
    products: [
      {
        name: 'Papier toaletowy',
        variants: ['biały', 'rumiankowy', '3-warstwowy'],
        packs: [['8 rolek', 6, 4.8, 40, 6], ['24 rolki', 2, 4.6, 40, 6]],
        shelfLifeDays: 3650,
      },
      { name: 'Ręczniki papierowe', variants: ['białe', 'z nadrukiem'], packs: [['2 rolki', 12, 3.6, 26, 8]], shelfLifeDays: 3650 },
      { name: 'Chusteczki higieniczne', variants: ['3-warstwowe', 'balsamiczne'], packs: [['10 × 10 szt.', 24, 2.0, 22, 12]], shelfLifeDays: 3650 },
    ],
  },
  {
    category: 'cosmetics',
    label: 'Kosmetyki',
    share: 0.22,
    demandWeight: 0.5,
    hazardous: false,
    brands: [
      'Aurelia', 'Ziołowa Łąka', 'Naturis', 'Lilia Polna', 'Czyściutka', 'Rumianek', 'Leśne Zioła', 'Miodowa Pszczółka',
      'Perłowa', 'Aloesowa', 'Słoneczna', 'Lawendowe Pole', 'Bambus', 'Jedwabna', 'Mleczna Kąpiel', 'Różana',
      'Kwiat Lipy', 'Morska Bryza', 'Brzozowa', 'Owsiany Sen',
    ],
    products: [
      {
        name: 'Szampon',
        variants: ['do włosów suchych', 'przeciwłupieżowy', 'do włosów farbowanych', 'męski'],
        packs: [['250 ml', 12, 3.6, 19, 14], ['400 ml', 12, 5.6, 22, 12]],
        shelfLifeDays: 900,
      },
      {
        name: 'Żel pod prysznic',
        variants: ['owocowy', 'męski', 'nawilżający'],
        packs: [['250 ml', 12, 3.6, 19, 14], ['500 ml', 12, 6.6, 22, 12]],
        shelfLifeDays: 900,
      },
      {
        name: 'Pasta do zębów',
        variants: ['wybielająca', 'miętowa', 'dla dzieci'],
        packs: [['75 ml', 24, 2.6, 14, 16], ['125 ml', 24, 4.0, 16, 14]],
        shelfLifeDays: 900,
      },
      {
        name: 'Mydło w płynie',
        variants: ['mleko i miód', 'oliwkowe', 'antybakteryjne'],
        packs: [['300 ml', 12, 4.2, 20, 14], ['500 ml', 12, 6.6, 24, 12]],
        shelfLifeDays: 900,
      },
      {
        name: 'Balsam do ciała',
        variants: ['nawilżający', 'ujędrniający'],
        packs: [['200 ml', 12, 3.0, 18, 14], ['400 ml', 12, 5.6, 22, 12]],
        shelfLifeDays: 900,
      },
      { name: 'Krem do rąk', variants: ['regenerujący', 'ochronny'], packs: [['100 ml', 24, 3.0, 14, 16]], shelfLifeDays: 900 },
    ],
  },
];

export const CATEGORY_LABELS = Object.fromEntries(CATEGORIES.map((c) => [c.category, c.label])) as Record<
  SkuCategory,
  string
>;
