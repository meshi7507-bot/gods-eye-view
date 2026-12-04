/**
 * @module flight/places
 * @description Starting places for flight mode, grouped by region: airports
 * (reference point and the true heading of a main runway) and remote spots
 * such as the poles, which start airborne. Coordinates are approximate
 * airport reference points, not surveyed runway thresholds, so a ground start
 * can sit beside the runway rather than on its centreline.
 */

/** @typedef {{id: string, name: string, lat: number, lon: number, heading: number, air?: number}} Place */

/**
 * Combat ranges are empty desert and ice, far from towns: the game's own
 * targets stand there, never real buildings.
 * @type {{region: string, combat?: boolean, places: Place[]}[]}
 */
export const REGIONS = [
  {
    region: 'ميادين القتال',
    combat: true,
    places: [
      {
        id: 'RUB',
        name: 'الربع الخالي',
        lat: 20.2,
        lon: 51.0,
        heading: 60,
        air: 1200,
      },
      {
        id: 'SAH',
        name: 'الصحراء الكبرى',
        lat: 23.4,
        lon: 13.2,
        heading: 90,
        air: 1200,
      },
      {
        id: 'NEV',
        name: 'صحراء نيفادا',
        lat: 37.6,
        lon: -116.9,
        heading: 0,
        air: 2600,
      },
      {
        id: 'ARC',
        name: 'جليد القطب الشمالي',
        lat: 86.0,
        lon: -40.0,
        heading: 180,
        air: 1200,
      },
      {
        id: 'ANT',
        name: 'هضبة أنتاركتيكا',
        lat: -82.0,
        lon: 60.0,
        heading: 0,
        air: 4500,
      },
    ],
  },
  {
    region: 'الشرق الأوسط',
    places: [
      {
        id: 'DXB',
        name: 'دبي الدولي',
        lat: 25.2528,
        lon: 55.3644,
        heading: 120,
      },
      { id: 'AUH', name: 'أبوظبي', lat: 24.433, lon: 54.6511, heading: 130 },
      {
        id: 'DOH',
        name: 'الدوحة - حمد',
        lat: 25.2731,
        lon: 51.6081,
        heading: 160,
      },
      {
        id: 'RUH',
        name: 'الرياض - الملك خالد',
        lat: 24.9576,
        lon: 46.6988,
        heading: 150,
      },
      {
        id: 'JED',
        name: 'جدة - الملك عبدالعزيز',
        lat: 21.6796,
        lon: 39.1565,
        heading: 160,
      },
      {
        id: 'KWI',
        name: 'الكويت الدولي',
        lat: 29.2266,
        lon: 47.9689,
        heading: 150,
      },
      {
        id: 'BGW',
        name: 'بغداد الدولي',
        lat: 33.2625,
        lon: 44.2346,
        heading: 150,
      },
      {
        id: 'EBL',
        name: 'أربيل الدولي',
        lat: 36.2376,
        lon: 43.9632,
        heading: 180,
      },
      {
        id: 'AMM',
        name: 'عمّان - الملكة علياء',
        lat: 31.7226,
        lon: 35.9932,
        heading: 80,
      },
      { id: 'BEY', name: 'بيروت', lat: 33.8209, lon: 35.4884, heading: 160 },
      { id: 'IST', name: 'إسطنبول', lat: 41.2753, lon: 28.7519, heading: 170 },
    ],
  },
  {
    region: 'أفريقيا',
    places: [
      {
        id: 'CAI',
        name: 'القاهرة الدولي',
        lat: 30.1219,
        lon: 31.4056,
        heading: 50,
      },
      {
        id: 'CMN',
        name: 'الدار البيضاء',
        lat: 33.3675,
        lon: -7.5898,
        heading: 170,
      },
      {
        id: 'JNB',
        name: 'جوهانسبرغ',
        lat: -26.1367,
        lon: 28.2411,
        heading: 30,
      },
      { id: 'NBO', name: 'نيروبي', lat: -1.3192, lon: 36.9278, heading: 60 },
      {
        id: 'KILI',
        name: 'فوق جبل كليمنجارو',
        lat: -3.0674,
        lon: 37.3556,
        heading: 90,
        air: 7000,
      },
    ],
  },
  {
    region: 'أوروبا',
    places: [
      { id: 'LHR', name: 'لندن هيثرو', lat: 51.47, lon: -0.4543, heading: 90 },
      {
        id: 'CDG',
        name: 'باريس شارل ديغول',
        lat: 49.0097,
        lon: 2.5479,
        heading: 90,
      },
      { id: 'FRA', name: 'فرانكفورت', lat: 50.0379, lon: 8.5622, heading: 70 },
      {
        id: 'ALPS',
        name: 'فوق جبال الألب',
        lat: 45.8326,
        lon: 6.8652,
        heading: 60,
        air: 5500,
      },
    ],
  },
  {
    region: 'آسيا',
    places: [
      {
        id: 'HND',
        name: 'طوكيو هانيدا',
        lat: 35.5494,
        lon: 139.7798,
        heading: 160,
      },
      {
        id: 'SIN',
        name: 'سنغافورة تشانغي',
        lat: 1.3644,
        lon: 103.9915,
        heading: 20,
      },
      { id: 'DEL', name: 'نيودلهي', lat: 28.5562, lon: 77.1, heading: 100 },
      {
        id: 'EVR',
        name: 'فوق قمة إيفرست',
        lat: 27.9881,
        lon: 86.925,
        heading: 0,
        air: 9500,
      },
    ],
  },
  {
    region: 'الأمريكتان',
    places: [
      {
        id: 'JFK',
        name: 'نيويورك جون كينيدي',
        lat: 40.6413,
        lon: -73.7781,
        heading: 130,
      },
      {
        id: 'LAX',
        name: 'لوس أنجلوس',
        lat: 33.9416,
        lon: -118.4085,
        heading: 70,
      },
      {
        id: 'GRU',
        name: 'ساو باولو',
        lat: -23.4356,
        lon: -46.4731,
        heading: 90,
      },
      {
        id: 'GCN',
        name: 'فوق الأخدود العظيم',
        lat: 36.1069,
        lon: -112.1129,
        heading: 90,
        air: 2800,
      },
    ],
  },
  {
    region: 'أوقيانوسيا',
    places: [
      { id: 'SYD', name: 'سيدني', lat: -33.9399, lon: 151.1753, heading: 160 },
      { id: 'AKL', name: 'أوكلاند', lat: -37.0082, lon: 174.785, heading: 50 },
    ],
  },
  {
    region: 'القطبان',
    places: [
      {
        id: 'NP',
        name: 'القطب الشمالي',
        lat: 89.99,
        lon: 0,
        heading: 180,
        air: 2500,
      },
      {
        id: 'LYR',
        name: 'سفالبارد - أقصى الشمال',
        lat: 78.2461,
        lon: 15.4656,
        heading: 100,
      },
      {
        id: 'SP',
        name: 'القطب الجنوبي',
        lat: -89.99,
        lon: 0,
        heading: 0,
        air: 4500,
      },
      {
        id: 'MCM',
        name: 'محطة ماكموردو - أنتاركتيكا',
        lat: -77.8419,
        lon: 166.6863,
        heading: 150,
        air: 1500,
      },
    ],
  },
];
