const bcciWhiteBall = 'https://www.bcci.tv/news/article/indias-squads-for-muthoot-fincorp-white-ball-series-against-sl-announced';
const bcciT20Scorecard = 'https://www.bcci.tv/matches/18d813c0-a7e3-42dd-a3a2-382251cc41ee/india-vs-sri-lanka/scorecard';
const bcciZimbabwe = 'https://www.bcci.tv/news/article/indias-squad-for-zimbabwe-odi-series-is-announced';
const bcciTest = 'https://www.bcci.tv/news/article/indias-odi-and-test-squads-for-new-zealand-tour-announced';
const caTest = 'https://www.cricket.com.au/news/4625007/australia-v-new-zealand-toss-and-teams-final-xi-latest-news-adelaide-test-mitch-swepson-michael-neser';
const caT20 = 'https://www.cricket.com.au/news/4617665/australia-england-fifth-t20i-toss-teams-manuka-oval-canberra-mitch-owen-thomas-rew-asa-tribe';
const caODI = 'https://www.cricket.com.au/news/4603676/australian-squads-for-white-ball-series-against-england';

export const teamProfiles = {
  IND: {
    name: 'India', code: 'IND', flag: '🇮🇳', coach: {
      name: 'Gautam Gambhir',
      source: 'https://www.bcci.tv/news/article/mr-gautam-gambhir-appointed-as-head-coach-team-india-senior-men',
    },
    squads: [
      {
        format: 't20i', event: 'India vs Sri Lanka · 1st T20I, Rajkot', date: '2026-12-22', opponent: 'Sri Lanka',
        captain: 'Shreyas Iyer', viceCaptain: 'Tilak Varma', keepers: ['Ishan Kishan', 'Prabhsimran Singh'],
        selection: bcciWhiteBall, lineup: bcciT20Scorecard,
        squad: [
          'Abhishek Sharma', 'Vaibhav Sooryavanshi', 'Tilak Varma', 'Shreyas Iyer', 'Axar Patel',
          'Shahbaz Ahmed', 'Naman Dhir', 'Shivam Dube', 'Ishan Kishan', 'Prabhsimran Singh',
          'Varun Chakaravarthy', 'Arshdeep Singh', 'Prince Yadav', 'Mohammed Siraj', 'Gurnoor Brar',
        ],
        xi: [
          'Vaibhav Sooryavanshi', 'Abhishek Sharma', 'Ishan Kishan', 'Shreyas Iyer', 'Tilak Varma',
          'Naman Dhir', 'Shivam Dube', 'Axar Patel', 'Arshdeep Singh', 'Varun Chakaravarthy', 'Prince Yadav',
        ],
      },
      {
        format: 'odi', event: 'India vs Zimbabwe · ODI series selection', date: '2026-12-23',
        captain: 'Shreyas Iyer', viceCaptain: 'Ishan Kishan', keepers: ['Ishan Kishan', 'Kumar Kushagra'],
        selection: bcciZimbabwe,
        squad: [
          'Shreyas Iyer', 'Virat Kohli', 'Rohit Sharma', 'Ishan Kishan', 'Ruturaj Gaikwad', 'Tilak Varma',
          'Kumar Kushagra', 'Axar Patel', 'Naman Dhir', 'Nitish Kumar Reddy', 'Prasidh Krishna',
          'Arshdeep Singh', 'Mohammed Siraj', 'Gurnoor Brar', 'Kuldeep Yadav',
        ],
        note: 'For the third ODI, Harsh Dubey and Anshul Kamboj replace Kuldeep Yadav and Mohammed Siraj.',
      },
      {
        format: 'test', event: 'India tour of New Zealand · Test series selection', date: '2026-10-16',
        captain: 'Shubman Gill', viceCaptain: 'KL Rahul', keepers: ['Rishabh Pant', 'Dhruv Jurel'],
        selection: bcciTest,
        squad: [
          'Shubman Gill', 'Yashasvi Jaiswal', 'KL Rahul', 'Devdutt Padikkal', 'Rishabh Pant', 'Dhruv Jurel',
          'Ravindra Jadeja', 'Anshul Kamboj', 'Jasprit Bumrah', 'Prasidh Krishna', 'Akash Deep',
          'Sai Sudharsan', 'Nitish Kumar Reddy', 'Washington Sundar', 'Kuldeep Yadav', 'Mohammed Siraj',
        ],
      },
    ],
  },
  AUS: {
    name: 'Australia', code: 'AUS', flag: '🇦🇺', coach: {
      name: 'Andrew McDonald',
      source: 'https://www.cricket.com.au/high-performance/coaching',
    },
    squads: [
      {
        format: 'test', event: 'Australia vs New Zealand · 2nd Test, Adelaide', date: '2026-12-17', opponent: 'New Zealand',
        captain: 'Steve Smith', keepers: ['Alex Carey'], selection: caTest, lineup: caTest,
        squad: [
          'Pat Cummins', 'Scott Boland', 'Alex Carey', 'Jack Clayton', 'Brendan Doggett', 'Cameron Green',
          'Josh Hazlewood', 'Travis Head', 'Josh Inglis', 'Matthew Kuhnemann', 'Michael Neser',
          'Matthew Renshaw', 'Steve Smith', 'Mitchell Starc', 'Mitch Swepson', 'Jake Weatherald',
        ],
        xi: [
          'Travis Head', 'Matthew Renshaw', 'Jack Clayton', 'Steve Smith', 'Cameron Green', 'Josh Inglis',
          'Alex Carey', 'Michael Neser', 'Mitchell Starc', 'Mitch Swepson', 'Scott Boland',
        ],
        unavailable: { 'Pat Cummins': 'Injured', 'Josh Hazlewood': 'Injured' },
      },
      {
        format: 't20i', event: 'Australia vs England · 5th T20I, Canberra', date: '2026-12-02', opponent: 'England',
        captain: 'Mitchell Marsh', keepers: ['Sam Harper'], selection: caT20, lineup: caT20,
        squad: [
          'Mitchell Marsh', 'Nikhil Chaudhary', 'Tim David', 'Joel Davies', 'Ben Dwarshuis', 'Jack Edwards',
          'Jake Fraser-McGurk', 'Sam Harper', 'Spencer Johnson', 'Riley Meredith', 'Mitch Owen', 'Lachlan Shaw',
          'Billy Stanlake', 'Henry Thornton', 'Adam Zampa',
        ],
        xi: [
          'Mitchell Marsh', 'Mitch Owen', 'Sam Harper', 'Nikhil Chaudhary', 'Tim David', 'Lachlan Shaw',
          'Jack Edwards', 'Joel Davies', 'Adam Zampa', 'Riley Meredith', 'Spencer Johnson',
        ],
        note: 'Andre Borovec led Australia for this white-ball series while Andrew McDonald focused on the Test side.',
        matchCoach: { name: 'Andre Borovec', source: caT20 },
      },
      {
        format: 'odi', event: 'Australia vs England · ODI series selection', date: '2026-11-03',
        captain: 'Mitchell Marsh', keepers: ['Alex Carey', 'Josh Inglis'], selection: caODI,
        squad: [
          'Mitchell Marsh', 'Xavier Bartlett', 'Mahli Beardman', 'Alex Carey', 'Cooper Connolly', 'Jack Edwards',
          'Cameron Green', 'Travis Head', 'Josh Inglis', 'Spencer Johnson', 'Ollie Peake', 'Matthew Renshaw',
          'Liam Scott', 'Adam Zampa',
        ],
      },
    ],
  },
};

const sachin = 'https://www.icc-cricket.com/hall-of-fame/hall-of-famers/hall-of-famer-sachin-tendulkar';
const murali = 'https://www.icc-cricket.com/news/muralidaran-formally-inducted-into-icc-cricket-hall-of-fame';

export const worldRecords = [
  {
    division: 'mens', format: 'test', title: 'Most career runs', player: 'Sachin Tendulkar',
    team: 'India', value: '15,921', detail: '200 Tests', source: sachin,
  },
  {
    division: 'mens', format: 'test', title: 'Most career wickets', player: 'Muttiah Muralitharan',
    team: 'Sri Lanka', value: '800', detail: '133 Tests', source: murali,
  },
  {
    division: 'mens', format: 'test', title: 'Highest individual score', player: 'Brian Lara',
    team: 'West Indies', value: '400*', detail: 'Against England in 2004',
    source: 'https://www.icc-cricket.com/hall-of-fame/hall-of-famers/hall-of-famer-brian-lara',
  },
  {
    division: 'mens', format: 'test', title: 'Best match bowling figures', player: 'Jim Laker',
    team: 'England', value: '19/90', detail: 'Against Australia in 1956',
    source: 'https://www.icc-cricket.com/hall-of-fame/hall-of-famers/hall-of-famer-jim-laker',
  },
  {
    division: 'mens', format: 'odi', title: 'Most career runs', player: 'Sachin Tendulkar',
    team: 'India', value: '18,426', detail: '463 ODIs', source: sachin,
  },
  {
    division: 'mens', format: 'odi', title: 'Most career wickets', player: 'Muttiah Muralitharan',
    team: 'Sri Lanka', value: '534', detail: '350 ODIs', source: murali,
  },
  {
    division: 'mens', format: 'odi', title: 'Highest individual score', player: 'Rohit Sharma',
    team: 'India', value: '264', detail: 'Against Sri Lanka in 2014',
    source: 'https://www.icc-cricket.com/news/rohits-264-studs-massive-indian-win',
  },
  {
    division: 'mens', format: 't20i', title: 'Career runs record', player: 'Babar Azam',
    team: 'Pakistan', value: '4,596', detail: 'Guinness record total through 24 February 2026',
    source: 'https://www.guinnessworldrecords.com/world-records/most-runs-in-twenty20-international-cricket-career',
  },
  {
    division: 'mens', format: 't20i', title: 'First to 200 career wickets', player: 'Rashid Khan',
    team: 'Afghanistan', value: '200', detail: 'Milestone reached in his 120th T20I',
    source: 'https://www.icc-cricket.com/news/rashid-makes-t20i-history-in-afghanistan-s-epic-comeback',
  },
  {
    division: 'mens', format: 't20i', title: 'Record innings in Harare', player: 'Aaron Finch',
    team: 'Australia', value: '172', detail: 'Against Zimbabwe in 2018',
    source: 'https://www.icc-cricket.com/news/aaron-finchs-record-172-routs-zimbabwe-by-100-runs',
  },
  {
    division: 'womens', format: 'odi', title: 'Highest individual score', player: 'Amelia Kerr',
    team: 'New Zealand', value: '232*', detail: 'Against Ireland in 2018',
    source: 'https://www.icc-cricket.com/news/teenage-kerr-stars-with-record-232-and-five-wickets-as-new-zealand-win-big',
  },
  {
    division: 'womens', format: 'odi', title: 'First ODI double-century', player: 'Belinda Clark',
    team: 'Australia', value: '229*', detail: 'Against Denmark in 1997',
    source: 'https://www.icc-cricket.com/news/fantastic-effort-belinda-clark-congratulates-amelia-kerr',
  },
  {
    division: 'womens', format: 't20i', title: 'Career runs milestone', player: 'Smriti Mandhana',
    team: 'India', value: '4,788', detail: 'Her total when she moved to No. 1 on 20 September 2026',
    source: 'https://www.icc-cricket.com/news/star-batter-mandhana-sets-historic-milestone-in-women-s-t20is',
  },
  {
    division: 'womens', format: 't20i', title: 'Career wickets milestone', player: 'Deepti Sharma',
    team: 'India', value: '152', detail: 'Her total when she moved to No. 1 on 30 December 2025',
    source: 'https://www.icc-cricket.com/news/deepti-s-historic-milestone-in-india-s-t20i-series-sweep',
  },
];
