// Story campaign: five chapters of battles rebuilt natively at 24x14 war table scale.
// Each stage uses the map legend of stages.js. Campaign data sits under the campaign property.

export const CAMPAIGN_CHAPTERS = [
  {
    "id": 1,
    "titleKey": "chapter.1.title",
    "descKey": "chapter.1.desc",
    "commanderKey": "commander.zhang_han.name",
    "bossStageId": "lishan_citadel"
  },
  {
    "id": 2,
    "titleKey": "chapter.2.title",
    "descKey": "chapter.2.desc",
    "commanderKey": "commander.wei_bao.name",
    "bossStageId": "puzhou_fort"
  },
  {
    "id": 3,
    "titleKey": "chapter.3.title",
    "descKey": "chapter.3.desc",
    "commanderKey": "commander.zang_tu.name",
    "bossStageId": "jicheng_keep"
  },
  {
    "id": 4,
    "titleKey": "chapter.4.title",
    "descKey": "chapter.4.desc",
    "commanderKey": "commander.long_ju.name",
    "bossStageId": "weishui_dam"
  },
  {
    "id": 5,
    "titleKey": "chapter.5.title",
    "descKey": "chapter.5.desc",
    "commanderKey": "commander.xiang_yu.name",
    "bossStageId": "gaixia"
  }
];

export const CAMPAIGN_STAGES = [
  {
    "id": "baoxie",
    "nameKey": "stage.baoxie.name",
    "subtitleKey": "stage.baoxie.subtitle",
    "briefKey": "stage.baoxie.brief",
    "playerGold": 1080,
    "playerProvisions": 691,
    "enemyBudget": 1320,
    "allowedDoctrines": [
      "IRON_WALL",
      "KILL_ZONE"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      "...T............T.......",
      "........................",
      "......^.......^.........",
      "...T....................",
      "........................",
      "......^..............^..",
      "........................",
      "........................",
      "......^..............^..",
      "........................",
      "...T....................",
      "......^.......^.........",
      "........................",
      "...T............T......."
    ],
    "campaign": {
      "chapter": 1,
      "order": 1,
      "commanderKey": null,
      "winKey": "stage.baoxie.win",
      "lossKey": "stage.baoxie.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "ARCHER"
        ],
        "stratagems": [],
        "scouts": false,
        "besiege": false
      },
      "seal3": {
        "id": "NO_ARCHER_LOSSES",
        "descKey": "seal3.baoxie"
      },
      "targetWinRate": 0.9,
      "aiProfile": {
        "commanderStyle": "OUTPOST_PATROL",
        "maxChaseGateGuard": 2,
        "sallyDelaySec": 999,
        "reserveGateHpPct": 0,
        "feintCount": 0,
        "ambushHoldDist": 2.5
      },
      "mechanics": [],
      "objective": {
        "type": "TAKE_TENT"
      }
    }
  },
  {
    "id": "chencang",
    "nameKey": "stage.chencang.name",
    "subtitleKey": "stage.chencang.subtitle",
    "briefKey": "stage.chencang.brief",
    "playerGold": 1440,
    "playerProvisions": 920,
    "enemyBudget": 950,
    "allowedDoctrines": [
      "IRON_WALL",
      "KILL_ZONE",
      "HAMMER_AND_ANVIL",
      "DECEPTIVE_TRAP"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      "...TTT.......T###.......",
      "...T.........T#S........",
      ".TTT....^....T#.........",
      "~.......^.....#.........",
      "~.............#.........",
      "~.............#S.....^..",
      "~.............#.........",
      "~........T....G.........",
      "~.............#......^..",
      "~.............#S........",
      "~.......^.....#.........",
      ".TTT....^....T#.........",
      "...T.........T#.........",
      "...TTT.......T###......."
    ],
    "campaign": {
      "chapter": 1,
      "order": 2,
      "commanderKey": null,
      "winKey": "stage.chencang.win",
      "lossKey": "stage.chencang.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "ARCHER",
          "SIEGE_RAM"
        ],
        "stratagems": [
          "DECOY"
        ],
        "scouts": false,
        "besiege": false
      },
      "seal3": {
        "id": "USE_DECOY_FAST_90",
        "descKey": "seal3.chencang"
      },
      "targetWinRate": 0.85,
      "aiProfile": {
        "commanderStyle": "PASS_GARRISON",
        "maxChaseGateGuard": 1.8,
        "sallyDelaySec": 999,
        "reserveGateHpPct": 0.5,
        "feintCount": 1,
        "ambushHoldDist": 3.4
      },
      "mechanics": [],
      "objective": {
        "type": "TAKE_TENT"
      }
    }
  },
  {
    "id": "yongcheng",
    "nameKey": "stage.yongcheng.name",
    "subtitleKey": "stage.yongcheng.subtitle",
    "briefKey": "stage.yongcheng.brief",
    "playerGold": 1093,
    "playerProvisions": 700,
    "enemyBudget": 960,
    "allowedDoctrines": [
      "HAMMER_AND_ANVIL",
      "IRON_WALL"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      ".TTTTT.....TTTT.........",
      ".TTT.........TT.........",
      ".TTT.........TT......^..",
      "........................",
      "........................",
      "........^...............",
      "........................",
      "................^.......",
      "........^...............",
      "........................",
      "........................",
      ".TTT.........TT......^..",
      ".TTT.........TT.........",
      ".TTTTT.....TTTT........."
    ],
    "campaign": {
      "chapter": 1,
      "order": 3,
      "commanderKey": null,
      "winKey": "stage.yongcheng.win",
      "lossKey": "stage.yongcheng.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "CAVALRY",
          "ARCHER",
          "SIEGE_RAM"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH"
        ],
        "scouts": true,
        "besiege": false
      },
      "seal3": {
        "id": "CAVALRY_AMBUSH_WIN",
        "descKey": "seal3.yongcheng"
      },
      "targetWinRate": 0.85,
      "aiProfile": {
        "commanderStyle": "OPEN_FIELD_BRACED",
        "maxChaseGateGuard": 2.2,
        "sallyDelaySec": 4,
        "reserveGateHpPct": 0,
        "feintCount": 0,
        "ambushHoldDist": 3.6
      },
      "mechanics": [],
      "objective": {
        "type": "KILL_COMMANDER"
      }
    }
  },
  {
    "id": "feiqiu",
    "nameKey": "stage.feiqiu.name",
    "subtitleKey": "stage.feiqiu.subtitle",
    "briefKey": "stage.feiqiu.brief",
    "playerGold": 1256,
    "playerProvisions": 804,
    "enemyBudget": 680,
    "allowedDoctrines": [
      "KILL_ZONE",
      "IRON_WALL"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      "...T.....~....###.......",
      ".........~....#S........",
      ".........~....#.........",
      "......^..=....#......^..",
      ".........~....#.........",
      ".........~....#S........",
      ".........~....#.........",
      "...T.....~....G.........",
      ".........~....#.........",
      ".........~....#S........",
      "......^..=....#......^..",
      ".........~....#.........",
      ".........~....#.........",
      "...T.....~....###......."
    ],
    "campaign": {
      "chapter": 1,
      "order": 4,
      "commanderKey": null,
      "winKey": "stage.feiqiu.win",
      "lossKey": "stage.feiqiu.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "CAVALRY",
          "ARCHER",
          "SIEGE_RAM"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "CAPTURE_FLAG",
        "descKey": "seal3.feiqiu"
      },
      "targetWinRate": 0.8,
      "aiProfile": {
        "commanderStyle": "FORD_KILLBOX",
        "maxChaseGateGuard": 1.8,
        "sallyDelaySec": 999,
        "reserveGateHpPct": 0.55,
        "feintCount": 0,
        "ambushHoldDist": 3.2
      },
      "mechanics": [],
      "objective": {
        "type": "TAKE_TENT"
      }
    }
  },
  {
    "id": "lishan_citadel",
    "nameKey": "stage.lishan_citadel.name",
    "subtitleKey": "stage.lishan_citadel.subtitle",
    "briefKey": "stage.lishan_citadel.brief",
    "playerGold": 1620,
    "playerProvisions": 960,
    "enemyBudget": 860,
    "allowedDoctrines": [
      "IRON_WALL",
      "HAMMER_AND_ANVIL"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      ".TTT.......T..###.......",
      ".T...........M#S........",
      ".T......^....M#.........",
      "........^....M#....##^..",
      ".............M#....#....",
      "...T.........M#S...#S...",
      ".............M#....G....",
      "..............G....#....",
      "...T.........M#....#....",
      ".............M#S...#S...",
      "........^....M#....##^..",
      ".T......^....M#.........",
      ".T...........M#.........",
      ".TTT.......T..###......."
    ],
    "campaign": {
      "chapter": 1,
      "order": 5,
      "commanderKey": "commander.zhang_han.name",
      "winKey": "stage.lishan_citadel.win",
      "lossKey": "stage.lishan_citadel.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "CAVALRY",
          "ARCHER",
          "ENGINEER",
          "SIEGE_RAM"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "NO_BESIEGE_WIN",
        "descKey": "seal3.lishan_citadel"
      },
      "targetWinRate": 0.8,
      "aiProfile": {
        "commanderStyle": "DISCIPLINED_RESERVE",
        "maxChaseGateGuard": 1.8,
        "sallyDelaySec": 18,
        "reserveGateHpPct": 0.5,
        "feintCount": 0,
        "ambushHoldDist": 3.5
      },
      "mechanics": [],
      "objective": {
        "type": "KILL_COMMANDER"
      }
    }
  },
  {
    "id": "hanyuan_island",
    "nameKey": "stage.hanyuan_island.name",
    "subtitleKey": "stage.hanyuan_island.subtitle",
    "briefKey": "stage.hanyuan_island.brief",
    "playerGold": 1317,
    "playerProvisions": 843,
    "enemyBudget": 1710,
    "allowedDoctrines": [
      "KILL_ZONE",
      "IRON_WALL"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      "...........~....#.......",
      "...........~....#S......",
      "......T....~....#.......",
      "...........=....#......^",
      "...........~....#.......",
      ".....~.....~....#S......",
      "...........~....#.......",
      "........^..~....G.......",
      ".....~.....~....#.......",
      "...........~....#S......",
      "...........=....#......^",
      "......T....~....#.......",
      "...........~....#.......",
      "...........~....#......."
    ],
    "campaign": {
      "chapter": 2,
      "order": 6,
      "commanderKey": null,
      "winKey": "stage.hanyuan_island.win",
      "lossKey": "stage.hanyuan_island.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "ARCHER",
          "ENGINEER",
          "SIEGE_RAM"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "DEATH_GROUND_2",
        "descKey": "seal3.hanyuan_island"
      },
      "targetWinRate": 0.75,
      "aiProfile": {
        "commanderStyle": "ISLAND_SCREEN",
        "maxChaseGateGuard": 2,
        "sallyDelaySec": 12,
        "reserveGateHpPct": 0.6,
        "feintCount": 1,
        "ambushHoldDist": 3.4
      },
      "mechanics": [],
      "objective": {
        "type": "HOLD_POINT",
        "point": {
          "col": 11,
          "row": 3,
          "radius": 1.75,
          "seconds": 155,
          "kind": "FORD"
        }
      }
    }
  },
  {
    "id": "linjin_bluff",
    "nameKey": "stage.linjin_bluff.name",
    "subtitleKey": "stage.linjin_bluff.subtitle",
    "briefKey": "stage.linjin_bluff.brief",
    "playerGold": 1507,
    "playerProvisions": 964,
    "enemyBudget": 1300,
    "allowedDoctrines": [
      "DECEPTIVE_TRAP",
      "HAMMER_AND_ANVIL"
    ],
    "flagPos": {
      "col": 21,
      "row": 8
    },
    "mapRows": [
      ".TTT....TTTT..TTTTTT....",
      ".T.......T......TTTT....",
      ".T.......T......TTTT....",
      "........^............^..",
      "........................",
      ".............T..........",
      "........................",
      ".............M###.......",
      ".............M#.........",
      ".............M#S........",
      "......^.......G.........",
      ".TTT.........M#......^..",
      ".TTT..........#.........",
      ".TTTTT.......T###......."
    ],
    "campaign": {
      "chapter": 2,
      "order": 7,
      "commanderKey": null,
      "winKey": "stage.linjin_bluff.win",
      "lossKey": "stage.linjin_bluff.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "ARCHER",
          "ENGINEER",
          "SIEGE_RAM"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "NO_SIEGE_RAM",
        "descKey": "seal3.linjin_bluff"
      },
      "targetWinRate": 0.75,
      "aiProfile": {
        "commanderStyle": "OPEN_FLANK_TRAP",
        "maxChaseGateGuard": 1.8,
        "sallyDelaySec": 16,
        "reserveGateHpPct": 0.65,
        "feintCount": 1,
        "ambushHoldDist": 3.6
      },
      "mechanics": [],
      "objective": {
        "type": "BURN_GRANARIES",
        "granaries": [
          {
            "col": 18,
            "row": 4,
            "hp": 960
          },
          {
            "col": 18,
            "row": 10,
            "hp": 960
          }
        ]
      }
    }
  },
  {
    "id": "anyi_ridge",
    "nameKey": "stage.anyi_ridge.name",
    "subtitleKey": "stage.anyi_ridge.subtitle",
    "briefKey": "stage.anyi_ridge.brief",
    "playerGold": 1378,
    "playerProvisions": 882,
    "enemyBudget": 1410,
    "allowedDoctrines": [
      "KILL_ZONE",
      "IRON_WALL",
      "HAMMER_AND_ANVIL"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      ".TTT.....T...^..#.......",
      ".T..............#S......",
      ".T.........^....#.......",
      ".........^...^..#.......",
      "................#.......",
      "...T.......^....#S.....^",
      "................#.......",
      "...........^....G.......",
      "...T.......^....#......^",
      "................#S......",
      ".........^...^..#.......",
      ".T.........^....#.......",
      ".T..............#.......",
      ".TTT.....T...^..#......."
    ],
    "campaign": {
      "chapter": 2,
      "order": 8,
      "commanderKey": null,
      "winKey": "stage.anyi_ridge.win",
      "lossKey": "stage.anyi_ridge.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "HORSE_ARCHER",
          "ARCHER",
          "ENGINEER",
          "SIEGE_RAM"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "FIRE_ATTACK",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "FAST_WIN_75",
        "descKey": "seal3.anyi_ridge"
      },
      "targetWinRate": 0.7,
      "aiProfile": {
        "commanderStyle": "TERRACED_ARCHERS",
        "maxChaseGateGuard": 1.8,
        "sallyDelaySec": 10,
        "reserveGateHpPct": 0.6,
        "feintCount": 0,
        "ambushHoldDist": 3
      },
      "mechanics": [],
      "objective": {
        "type": "HOLD_POINT",
        "point": {
          "col": 16,
          "row": 7,
          "radius": 1.75,
          "seconds": 115,
          "kind": "GATEHOUSE"
        }
      }
    }
  },
  {
    "id": "pingyang_road",
    "nameKey": "stage.pingyang_road.name",
    "subtitleKey": "stage.pingyang_road.subtitle",
    "briefKey": "stage.pingyang_road.brief",
    "playerGold": 1409,
    "playerProvisions": 902,
    "enemyBudget": 1390,
    "allowedDoctrines": [
      "XIANG_YU_VANGUARD",
      "HAMMER_AND_ANVIL"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      ".TTT.........T..........",
      "........................",
      "........^...............",
      "...T.........#..........",
      ".............#..........",
      ".............G.....^....",
      ".............#..........",
      ".............#..........",
      ".............G.....^....",
      ".............#S.........",
      "...T.........#..........",
      "........^...............",
      "........................",
      ".TTT.........T.........."
    ],
    "campaign": {
      "chapter": 2,
      "order": 9,
      "commanderKey": null,
      "winKey": "stage.pingyang_road.win",
      "lossKey": "stage.pingyang_road.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "HORSE_ARCHER",
          "ARCHER",
          "ENGINEER",
          "SIEGE_RAM"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "FIRE_ATTACK",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "WIN_BEFORE_RELIEF_45",
        "descKey": "seal3.pingyang_road"
      },
      "targetWinRate": 0.7,
      "aiProfile": {
        "commanderStyle": "DELAY_FOR_RELIEF",
        "maxChaseGateGuard": 2,
        "sallyDelaySec": 12,
        "reserveGateHpPct": 0.6,
        "feintCount": 1,
        "ambushHoldDist": 3.4
      },
      "mechanics": [
        {
          "type": "REINFORCEMENTS",
          "trigger": "TIMER",
          "tick": 1350,
          "spawns": [
            {
              "unitType": "CAVALRY",
              "col": 23,
              "row": 2
            },
            {
              "unitType": "CAVALRY",
              "col": 23,
              "row": 7
            },
            {
              "unitType": "CAVALRY",
              "col": 23,
              "row": 11
            }
          ]
        }
      ],
      "objective": {
        "type": "ESCORT_TRAIN",
        "targetPos": {
          "col": 20,
          "row": 7,
          "radius": 1.8
        }
      }
    }
  },
  {
    "id": "puzhou_fort",
    "nameKey": "stage.puzhou_fort.name",
    "subtitleKey": "stage.puzhou_fort.subtitle",
    "briefKey": "stage.puzhou_fort.brief",
    "playerGold": 1920,
    "playerProvisions": 1120,
    "enemyBudget": 1720,
    "allowedDoctrines": [
      "XIANG_YU_VANGUARD",
      "KILL_ZONE"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      "~....TT......T######....",
      "~....T.......M#S........",
      "~....T...^...M#.........",
      "~.............G....##^..",
      "~............M#....#....",
      "~.......T....M#S...#S...",
      "~............M#....G....",
      "~............M#....#....",
      "~.......T....M#....#....",
      "~............M#S...#S...",
      "~.............G....##^..",
      "~....T...^...M#.........",
      "~....T.......M#.........",
      "~....TT......T######...."
    ],
    "campaign": {
      "chapter": 2,
      "order": 10,
      "commanderKey": "commander.wei_bao.name",
      "winKey": "stage.puzhou_fort.win",
      "lossKey": "stage.puzhou_fort.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "HORSE_ARCHER",
          "ARCHER",
          "ENGINEER",
          "SIEGE_RAM",
          "SIEGE_TOWER"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "FIRE_ATTACK",
          "FEIGNED_RETREAT",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "CAPTURE_FLAG",
        "descKey": "seal3.puzhou_fort"
      },
      "targetWinRate": 0.65,
      "aiProfile": {
        "commanderStyle": "WEI_BAO_FLANK_RELIEF",
        "maxChaseGateGuard": 1.8,
        "sallyDelaySec": 4,
        "reserveGateHpPct": 0.55,
        "feintCount": 1,
        "ambushHoldDist": 3.8
      },
      "mechanics": [
        {
          "type": "REINFORCEMENTS",
          "trigger": "TIMER",
          "tick": 1050,
          "spawns": [
            {
              "unitType": "CAVALRY",
              "col": 21,
              "row": 0
            },
            {
              "unitType": "CAVALRY",
              "col": 23,
              "row": 0
            },
            {
              "unitType": "INFANTRY",
              "col": 23,
              "row": 2
            }
          ]
        }
      ],
      "objective": {
        "type": "TAKE_TENT"
      }
    }
  },
  {
    "id": "jingxing",
    "nameKey": "stage.jingxing.name",
    "subtitleKey": "stage.jingxing.subtitle",
    "briefKey": "stage.jingxing.brief",
    "playerGold": 1645,
    "playerProvisions": 1053,
    "enemyBudget": 1670,
    "allowedDoctrines": [
      "XIANG_YU_VANGUARD",
      "KILL_ZONE",
      "HAMMER_AND_ANVIL"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      "~.....TTT~....###.......",
      "~........~....#S........",
      "~....T...~...M#.........",
      "~.......^=...M#......^..",
      "~........~...M#.........",
      "~........~...M#S........",
      "~........~...M#.........",
      "~....^...~....G.........",
      "~........~...M#.........",
      "~........~...M#S........",
      "~.......^=...M#......^..",
      "~....T...~...M#.........",
      "~........~....#.........",
      "~.....TTT~....###......."
    ],
    "campaign": {
      "chapter": 3,
      "order": 11,
      "commanderKey": "commander.chen_yu.name",
      "winKey": "stage.jingxing.win",
      "lossKey": "stage.jingxing.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "HORSE_ARCHER",
          "ARCHER",
          "ENGINEER",
          "SIEGE_RAM",
          "SIEGE_TOWER",
          "GREAT_CROSSBOW"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "FIRE_ATTACK",
          "NIGHT_RAID",
          "FEIGNED_RETREAT",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "DEATH_GROUND_4",
        "descKey": "seal3.jingxing"
      },
      "targetWinRate": 0.65,
      "aiProfile": {
        "commanderStyle": "CHEN_YU_SALLY",
        "maxChaseGateGuard": 2.2,
        "sallyDelaySec": 4,
        "reserveGateHpPct": 0.65,
        "feintCount": 0,
        "ambushHoldDist": 3.4
      },
      "mechanics": [],
      "objective": {
        "type": "SURVIVE_RELIEF",
        "surviveSeconds": 260
      }
    }
  },
  {
    "id": "taihang_defile",
    "nameKey": "stage.taihang_defile.name",
    "subtitleKey": "stage.taihang_defile.subtitle",
    "briefKey": "stage.taihang_defile.brief",
    "playerGold": 1501,
    "playerProvisions": 961,
    "enemyBudget": 2160,
    "allowedDoctrines": [
      "KILL_ZONE",
      "DECEPTIVE_TRAP"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      "#....TTTT....##.........",
      "#....TT......#S.........",
      "#....TT......#..........",
      "......^......#.....^....",
      ".............#..........",
      ".T...........#S.........",
      ".............#..........",
      ".............G..........",
      ".T...........#..........",
      ".............#S.........",
      "......^......#.....^....",
      "#....TT......#..........",
      "#....TT......#..........",
      "#....TTTT....##........."
    ],
    "campaign": {
      "chapter": 3,
      "order": 12,
      "commanderKey": null,
      "winKey": "stage.taihang_defile.win",
      "lossKey": "stage.taihang_defile.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "HORSE_ARCHER",
          "ARCHER",
          "ENGINEER",
          "SIEGE_RAM",
          "SIEGE_TOWER",
          "GREAT_CROSSBOW"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "FIRE_ATTACK",
          "NIGHT_RAID",
          "FEIGNED_RETREAT",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "NO_FIRE_DEATHS_70",
        "descKey": "seal3.taihang_defile"
      },
      "targetWinRate": 0.6,
      "aiProfile": {
        "commanderStyle": "SCORCHED_DEFILE",
        "maxChaseGateGuard": 1.8,
        "sallyDelaySec": 999,
        "reserveGateHpPct": 0.55,
        "feintCount": 1,
        "ambushHoldDist": 3.4
      },
      "mechanics": [
        {
          "type": "FIRE_ZONE",
          "trigger": "TIMER",
          "igniteTick": 360,
          "durationSec": 18,
          "spreadSteps": 1,
          "tiles": [
            {
              "col": 6,
              "row": 2
            },
            {
              "col": 8,
              "row": 2
            },
            {
              "col": 6,
              "row": 11
            },
            {
              "col": 8,
              "row": 11
            }
          ]
        }
      ],
      "objective": {
        "type": "ESCORT_TRAIN",
        "targetPos": {
          "col": 20,
          "row": 7,
          "radius": 1.8
        }
      }
    }
  },
  {
    "id": "gaocheng_depot",
    "nameKey": "stage.gaocheng_depot.name",
    "subtitleKey": "stage.gaocheng_depot.subtitle",
    "briefKey": "stage.gaocheng_depot.brief",
    "playerGold": 1713,
    "playerProvisions": 1096,
    "enemyBudget": 960,
    "allowedDoctrines": [
      "IRON_WALL",
      "KILL_ZONE"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      "...T..^....^..#.........",
      "..............#S........",
      "......^.......G.........",
      "...T.........M#......^..",
      ".............M#.........",
      "...........T.M#S........",
      ".............M#.........",
      ".........T....G.........",
      "...........T.M#.........",
      ".............M#S........",
      "...T.........M#......^..",
      "......^......M#.........",
      "..............#.........",
      "...T..........###......."
    ],
    "campaign": {
      "chapter": 3,
      "order": 13,
      "commanderKey": null,
      "winKey": "stage.gaocheng_depot.win",
      "lossKey": "stage.gaocheng_depot.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "HORSE_ARCHER",
          "ARCHER",
          "ENGINEER",
          "SIEGE_RAM",
          "SIEGE_TOWER",
          "GREAT_CROSSBOW"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "FIRE_ATTACK",
          "NIGHT_RAID",
          "FEIGNED_RETREAT",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "CHU_SONGS_ROUT_2",
        "descKey": "seal3.gaocheng_depot"
      },
      "targetWinRate": 0.6,
      "aiProfile": {
        "commanderStyle": "GRANARY_HOLD",
        "maxChaseGateGuard": 1.8,
        "sallyDelaySec": 20,
        "reserveGateHpPct": 0.6,
        "feintCount": 0,
        "ambushHoldDist": 3.2
      },
      "mechanics": [
        {
          "type": "FIRE_ZONE",
          "trigger": "TIMER",
          "igniteTick": 90,
          "durationSec": 24,
          "spreadSteps": 0,
          "tiles": [
            {
              "col": 11,
              "row": 5
            },
            {
              "col": 11,
              "row": 7
            },
            {
              "col": 11,
              "row": 8
            },
            {
              "col": 13,
              "row": 7
            }
          ]
        }
      ],
      "objective": {
        "type": "BURN_GRANARIES",
        "granaries": [
          {
            "col": 18,
            "row": 3,
            "hp": 1020
          },
          {
            "col": 18,
            "row": 7,
            "hp": 1020
          },
          {
            "col": 18,
            "row": 11,
            "hp": 1020
          }
        ]
      }
    }
  },
  {
    "id": "juyong_palisade",
    "nameKey": "stage.juyong_palisade.name",
    "subtitleKey": "stage.juyong_palisade.subtitle",
    "briefKey": "stage.juyong_palisade.brief",
    "playerGold": 1562,
    "playerProvisions": 1000,
    "enemyBudget": 1650,
    "allowedDoctrines": [
      "KILL_ZONE",
      "IRON_WALL"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      ".TTT.....T....###.......",
      ".TTT..........#S........",
      ".TTT....^.....#.........",
      "......T.......#......^..",
      "..............#.........",
      ".T............#S........",
      "..............#.........",
      "........^.....G.........",
      ".T............#.........",
      "..............#S........",
      "......T.......#......^..",
      ".TTT....^.....#.........",
      ".TTT..........#.........",
      ".TTT.....T....###......."
    ],
    "campaign": {
      "chapter": 3,
      "order": 14,
      "commanderKey": null,
      "winKey": "stage.juyong_palisade.win",
      "lossKey": "stage.juyong_palisade.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "HORSE_ARCHER",
          "ARCHER",
          "ENGINEER",
          "SIEGE_RAM",
          "SIEGE_TOWER",
          "TREBUCHET",
          "GREAT_CROSSBOW"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "FIRE_ATTACK",
          "NIGHT_RAID",
          "FEIGNED_RETREAT",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "DESTROY_ALL_TOWERS",
        "descKey": "seal3.juyong_palisade"
      },
      "targetWinRate": 0.6,
      "aiProfile": {
        "commanderStyle": "WATCHTOWER_SCREEN",
        "maxChaseGateGuard": 1.8,
        "sallyDelaySec": 999,
        "reserveGateHpPct": 0.55,
        "feintCount": 0,
        "ambushHoldDist": 3.4
      },
      "mechanics": [
        {
          "type": "WATCHTOWER",
          "towers": [
            {
              "col": 13,
              "row": 3,
              "hp": 180,
              "revealRadius": 5.6,
              "archerRangeBonus": 0.15
            },
            {
              "col": 13,
              "row": 10,
              "hp": 180,
              "revealRadius": 5.6,
              "archerRangeBonus": 0.15
            }
          ]
        }
      ],
      "objective": {
        "type": "HOLD_POINT",
        "point": {
          "col": 14,
          "row": 7,
          "radius": 1.75,
          "seconds": 118,
          "kind": "GATEHOUSE"
        }
      }
    }
  },
  {
    "id": "jicheng_keep",
    "nameKey": "stage.jicheng_keep.name",
    "subtitleKey": "stage.jicheng_keep.subtitle",
    "briefKey": "stage.jicheng_keep.brief",
    "playerGold": 2120,
    "playerProvisions": 1240,
    "enemyBudget": 2660,
    "allowedDoctrines": [
      "KILL_ZONE",
      "IRON_WALL",
      "HAMMER_AND_ANVIL"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      ".TTT.....T....######....",
      ".T...........M#S........",
      ".T......^....M#.........",
      "..............G....##^..",
      ".............M#....#....",
      "...T....^....M#S...#S...",
      ".............M#....G....",
      ".............M#....#....",
      "...T....^....M#....#....",
      ".............M#S...#S...",
      "..............G....##^..",
      ".T......^....M#.........",
      ".T...........M#.........",
      ".TTT.....T....######...."
    ],
    "campaign": {
      "chapter": 3,
      "order": 15,
      "commanderKey": "commander.zang_tu.name",
      "winKey": "stage.jicheng_keep.win",
      "lossKey": "stage.jicheng_keep.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "HORSE_ARCHER",
          "ARCHER",
          "ENGINEER",
          "SIEGE_RAM",
          "SIEGE_TOWER",
          "TREBUCHET",
          "GREAT_CROSSBOW"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "FIRE_ATTACK",
          "NIGHT_RAID",
          "FEIGNED_RETREAT",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "FAST_WIN_85",
        "descKey": "seal3.jicheng_keep"
      },
      "targetWinRate": 0.55,
      "aiProfile": {
        "commanderStyle": "ZANG_TU_CITADEL",
        "maxChaseGateGuard": 1.8,
        "sallyDelaySec": 5,
        "reserveGateHpPct": 0.65,
        "feintCount": 1,
        "ambushHoldDist": 3.5
      },
      "mechanics": [
        {
          "type": "WATCHTOWER",
          "towers": [
            {
              "col": 16,
              "row": 7,
              "hp": 180,
              "revealRadius": 5.6,
              "archerRangeBonus": 0.15
            }
          ]
        },
        {
          "type": "REINFORCEMENTS",
          "trigger": "GATE_BREACH",
          "tick": 1650,
          "spawns": [
            {
              "unitType": "CAVALRY",
              "col": 23,
              "row": 2
            },
            {
              "unitType": "CAVALRY",
              "col": 23,
              "row": 11
            },
            {
              "unitType": "INFANTRY",
              "col": 21,
              "row": 7
            }
          ]
        }
      ],
      "objective": {
        "type": "KILL_COMMANDER"
      }
    }
  },
  {
    "id": "lixia_gate",
    "nameKey": "stage.lixia_gate.name",
    "subtitleKey": "stage.lixia_gate.subtitle",
    "briefKey": "stage.lixia_gate.brief",
    "playerGold": 1624,
    "playerProvisions": 1039,
    "enemyBudget": 2270,
    "allowedDoctrines": [
      "IRON_WALL",
      "HAMMER_AND_ANVIL"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      ".TTT..........###.......",
      ".T............#S........",
      ".T......^.....#.........",
      "..............#......^..",
      "..............#.........",
      "......T.......#S........",
      "..............#.........",
      "..............G.........",
      "......T.......#.........",
      "..............#S........",
      "..............#......^..",
      ".T......^.....#.........",
      ".T............#.........",
      ".TTT..........###......."
    ],
    "campaign": {
      "chapter": 4,
      "order": 16,
      "commanderKey": null,
      "winKey": "stage.lixia_gate.win",
      "lossKey": "stage.lixia_gate.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "HORSE_ARCHER",
          "ARCHER",
          "ENGINEER",
          "GENERAL",
          "SIEGE_RAM",
          "SIEGE_TOWER",
          "TREBUCHET",
          "GREAT_CROSSBOW"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "FIRE_ATTACK",
          "NIGHT_RAID",
          "FEIGNED_RETREAT",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "CLEAR_2_CALTROPS_NO_CAV_HIT",
        "descKey": "seal3.lixia_gate"
      },
      "targetWinRate": 0.55,
      "aiProfile": {
        "commanderStyle": "SPIKED_PERIMETER",
        "maxChaseGateGuard": 1.8,
        "sallyDelaySec": 18,
        "reserveGateHpPct": 0.6,
        "feintCount": 0,
        "ambushHoldDist": 3.4
      },
      "mechanics": [
        {
          "type": "CALTROPS",
          "hurtsBothCavalry": true,
          "clearTimeSec": 2.5,
          "cavDamage": 24,
          "cavMoraleShock": 12,
          "slowSec": 4,
          "slowMult": 0.4,
          "tiles": [
            {
              "col": 11,
              "row": 2
            },
            {
              "col": 11,
              "row": 3
            },
            {
              "col": 13,
              "row": 7
            },
            {
              "col": 11,
              "row": 10
            },
            {
              "col": 11,
              "row": 11
            }
          ]
        }
      ],
      "objective": {
        "type": "HOLD_POINT",
        "point": {
          "col": 14,
          "row": 7,
          "radius": 1.75,
          "seconds": 118,
          "kind": "GATEHOUSE"
        }
      }
    }
  },
  {
    "id": "jishui_dyke",
    "nameKey": "stage.jishui_dyke.name",
    "subtitleKey": "stage.jishui_dyke.subtitle",
    "briefKey": "stage.jishui_dyke.brief",
    "playerGold": 1851,
    "playerProvisions": 1185,
    "enemyBudget": 2040,
    "allowedDoctrines": [
      "IRON_WALL",
      "DECEPTIVE_TRAP"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      ".........~....###.......",
      ".........~....#S........",
      "......^..~...M#.........",
      "...T.....=...M#......^..",
      ".........~...M#.........",
      ".........~...M#S........",
      ".........~...M#.........",
      "...T.....=....G.........",
      ".........~...M#.........",
      ".........~...M#S........",
      ".........=...M#......^..",
      ".....^...~...M#.........",
      ".........~....#.........",
      ".........~....###......."
    ],
    "campaign": {
      "chapter": 4,
      "order": 17,
      "commanderKey": null,
      "winKey": "stage.jishui_dyke.win",
      "lossKey": "stage.jishui_dyke.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "HORSE_ARCHER",
          "ARCHER",
          "ENGINEER",
          "GENERAL",
          "SIEGE_RAM",
          "SIEGE_TOWER",
          "TREBUCHET",
          "GREAT_CROSSBOW"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "FIRE_ATTACK",
          "NIGHT_RAID",
          "FEIGNED_RETREAT",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "FLOOD_2_CHU",
        "descKey": "seal3.jishui_dyke"
      },
      "targetWinRate": 0.55,
      "aiProfile": {
        "commanderStyle": "DYKE_HOLD",
        "maxChaseGateGuard": 1.8,
        "sallyDelaySec": 15,
        "reserveGateHpPct": 0.6,
        "feintCount": 1,
        "ambushHoldDist": 3.4
      },
      "mechanics": [
        {
          "type": "FLOOD_SLUICE",
          "mode": "BREAKABLE_SLUICE",
          "sluicePos": {
            "col": 9,
            "row": 3
          },
          "hp": 180,
          "burstDamage": 32,
          "burstMoraleShock": 18,
          "laneTiles": [
            {
              "col": 11,
              "row": 8
            },
            {
              "col": 12,
              "row": 8
            },
            {
              "col": 11,
              "row": 9
            },
            {
              "col": 11,
              "row": 10
            },
            {
              "col": 12,
              "row": 10
            },
            {
              "col": 11,
              "row": 11
            },
            {
              "col": 12,
              "row": 11
            },
            {
              "col": 11,
              "row": 12
            },
            {
              "col": 13,
              "row": 8
            },
            {
              "col": 13,
              "row": 9
            },
            {
              "col": 13,
              "row": 10
            },
            {
              "col": 13,
              "row": 11
            },
            {
              "col": 13,
              "row": 12
            }
          ]
        }
      ],
      "objective": {
        "type": "SURVIVE_RELIEF",
        "surviveSeconds": 260
      }
    }
  },
  {
    "id": "linzi_crossroads",
    "nameKey": "stage.linzi_crossroads.name",
    "subtitleKey": "stage.linzi_crossroads.subtitle",
    "briefKey": "stage.linzi_crossroads.brief",
    "playerGold": 1685,
    "playerProvisions": 1078,
    "enemyBudget": 1530,
    "allowedDoctrines": [
      "KILL_ZONE",
      "DECEPTIVE_TRAP"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      ".TTT.....^...##....#....",
      ".T...........#S....#S...",
      ".T...........#.....#....",
      "........T....#.....G....",
      ".............#.....#....",
      ".............G.....#S...",
      ".............#.....#....",
      "...T.........#.....#....",
      ".............#.....#....",
      ".............#S....#S...",
      "........T....#.....G....",
      ".T...........#.....#....",
      ".T...........#.....#....",
      ".TTT.....^...##....#...."
    ],
    "campaign": {
      "chapter": 4,
      "order": 18,
      "commanderKey": null,
      "winKey": "stage.linzi_crossroads.win",
      "lossKey": "stage.linzi_crossroads.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "HORSE_ARCHER",
          "ARCHER",
          "ENGINEER",
          "GENERAL",
          "SIEGE_RAM",
          "SIEGE_TOWER",
          "TREBUCHET",
          "GREAT_CROSSBOW"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "FIRE_ATTACK",
          "NIGHT_RAID",
          "FEIGNED_RETREAT",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "CAPTURE_FLAG",
        "descKey": "seal3.linzi_crossroads"
      },
      "targetWinRate": 0.55,
      "aiProfile": {
        "commanderStyle": "COURTYARD_TRAP",
        "maxChaseGateGuard": 1.8,
        "sallyDelaySec": 8,
        "reserveGateHpPct": 0.65,
        "feintCount": 1,
        "ambushHoldDist": 3.5
      },
      "mechanics": [
        {
          "type": "FIRE_ZONE",
          "trigger": "GATE_BREACH",
          "durationSec": 20,
          "spreadSteps": 0,
          "tiles": [
            {
              "col": 14,
              "row": 5
            },
            {
              "col": 14,
              "row": 7
            },
            {
              "col": 14,
              "row": 8
            },
            {
              "col": 16,
              "row": 7
            }
          ]
        }
      ],
      "objective": {
        "type": "TAKE_TENT"
      }
    }
  },
  {
    "id": "gaomi_ford",
    "nameKey": "stage.gaomi_ford.name",
    "subtitleKey": "stage.gaomi_ford.subtitle",
    "briefKey": "stage.gaomi_ford.brief",
    "playerGold": 1919,
    "playerProvisions": 1228,
    "enemyBudget": 4190,
    "allowedDoctrines": [
      "KILL_ZONE",
      "IRON_WALL"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      "...T.....~....###.......",
      ".........~....#S........",
      ".........=.^.M#.........",
      "...T.....~...M#......^..",
      ".........~...M#.........",
      ".........~...M#S........",
      ".........~...M#.........",
      "......^..=....G.........",
      ".........~...M#.........",
      ".........~...M#S........",
      "...T.....~...M#......^..",
      ".........=.^.M#.........",
      ".........~....#.........",
      "...T.....~....###......."
    ],
    "campaign": {
      "chapter": 4,
      "order": 19,
      "commanderKey": null,
      "winKey": "stage.gaomi_ford.win",
      "lossKey": "stage.gaomi_ford.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "HORSE_ARCHER",
          "ARCHER",
          "ENGINEER",
          "GENERAL",
          "SIEGE_RAM",
          "SIEGE_TOWER",
          "TREBUCHET",
          "GREAT_CROSSBOW"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "FIRE_ATTACK",
          "NIGHT_RAID",
          "FEIGNED_RETREAT",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "POSITIVE_PROV_65_SURVIVAL",
        "descKey": "seal3.gaomi_ford"
      },
      "targetWinRate": 0.5,
      "aiProfile": {
        "commanderStyle": "CROSSING_OVERWATCH",
        "maxChaseGateGuard": 1.8,
        "sallyDelaySec": 999,
        "reserveGateHpPct": 0.6,
        "feintCount": 0,
        "ambushHoldDist": 3.4
      },
      "mechanics": [
        {
          "type": "WATCHTOWER",
          "towers": [
            {
              "col": 13,
              "row": 2,
              "hp": 180,
              "revealRadius": 5.6,
              "archerRangeBonus": 0.15
            },
            {
              "col": 13,
              "row": 11,
              "hp": 180,
              "revealRadius": 5.6,
              "archerRangeBonus": 0.15
            }
          ]
        }
      ],
      "objective": {
        "type": "HOLD_POINT",
        "point": {
          "col": 9,
          "row": 7,
          "radius": 1.75,
          "seconds": 155,
          "kind": "FORD"
        }
      }
    }
  },
  {
    "id": "weishui_dam",
    "nameKey": "stage.weishui_dam.name",
    "subtitleKey": "stage.weishui_dam.subtitle",
    "briefKey": "stage.weishui_dam.brief",
    "playerGold": 2891,
    "playerProvisions": 1850,
    "enemyBudget": 3807,
    "allowedDoctrines": [
      "XIANG_YU_VANGUARD",
      "HAMMER_AND_ANVIL"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      ".........~~~....######..",
      ".........~~~....#S......",
      "......T..===....#.......",
      "...^.....===....#..##..^",
      ".........~~~....#..#....",
      ".........===....#S.#S...",
      ".........~~~....#..G....",
      "......T..===....G..#....",
      ".........===....#..#....",
      ".........~~~....#S.#S...",
      "...^.....===....#..##..^",
      "......T..===....#.......",
      ".........~~~....#.......",
      ".........~~~....######.."
    ],
    "campaign": {
      "chapter": 4,
      "order": 20,
      "commanderKey": "commander.long_ju.name",
      "winKey": "stage.weishui_dam.win",
      "lossKey": "stage.weishui_dam.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "HORSE_ARCHER",
          "ARCHER",
          "ENGINEER",
          "GENERAL",
          "SIEGE_RAM",
          "SIEGE_TOWER",
          "TREBUCHET",
          "GREAT_CROSSBOW"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "FIRE_ATTACK",
          "NIGHT_RAID",
          "FEIGNED_RETREAT",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "WEISHUI_FLOOD_3_CHU",
        "descKey": "seal3.weishui_dam"
      },
      "targetWinRate": 0.5,
      "aiProfile": {
        "commanderStyle": "LONG_JU_VANGUARD_CROSSING",
        "maxChaseGateGuard": 2.2,
        "sallyDelaySec": 0,
        "reserveGateHpPct": 0.7,
        "feintCount": 0,
        "ambushHoldDist": 3.4
      },
      "mechanics": [
        {
          "type": "FLOOD_SLUICE",
          "mode": "PLAYER_DAM",
          "sluicePos": {
            "col": 8,
            "row": 2
          },
          "burstDamage": 64,
          "burstMoraleShock": 32,
          "floodSeconds": 24,
          "laneTiles": [
            {
              "col": 9,
              "row": 2
            },
            {
              "col": 10,
              "row": 2
            },
            {
              "col": 9,
              "row": 3
            },
            {
              "col": 11,
              "row": 2
            },
            {
              "col": 12,
              "row": 2
            },
            {
              "col": 11,
              "row": 3
            },
            {
              "col": 10,
              "row": 3
            },
            {
              "col": 9,
              "row": 4
            },
            {
              "col": 12,
              "row": 3
            },
            {
              "col": 11,
              "row": 4
            },
            {
              "col": 9,
              "row": 5
            },
            {
              "col": 10,
              "row": 5
            },
            {
              "col": 9,
              "row": 6
            },
            {
              "col": 11,
              "row": 5
            },
            {
              "col": 12,
              "row": 5
            },
            {
              "col": 11,
              "row": 6
            },
            {
              "col": 9,
              "row": 7
            },
            {
              "col": 10,
              "row": 7
            },
            {
              "col": 9,
              "row": 8
            },
            {
              "col": 11,
              "row": 7
            },
            {
              "col": 12,
              "row": 7
            },
            {
              "col": 11,
              "row": 8
            },
            {
              "col": 10,
              "row": 8
            },
            {
              "col": 9,
              "row": 9
            },
            {
              "col": 12,
              "row": 8
            },
            {
              "col": 11,
              "row": 9
            },
            {
              "col": 9,
              "row": 10
            },
            {
              "col": 10,
              "row": 10
            },
            {
              "col": 9,
              "row": 11
            },
            {
              "col": 11,
              "row": 10
            },
            {
              "col": 12,
              "row": 10
            },
            {
              "col": 11,
              "row": 11
            },
            {
              "col": 10,
              "row": 11
            }
          ]
        },
        {
          "type": "REINFORCEMENTS",
          "trigger": "TIMER",
          "tick": 750,
          "spawns": [
            {
              "unitType": "CAVALRY",
              "col": 19,
              "row": 3
            },
            {
              "unitType": "CAVALRY",
              "col": 19,
              "row": 10
            },
            {
              "unitType": "INFANTRY",
              "col": 19,
              "row": 7
            }
          ]
        }
      ],
      "objective": {
        "type": "KILL_COMMANDER"
      }
    }
  },
  {
    "id": "gucheng_night",
    "nameKey": "stage.gucheng_night.name",
    "subtitleKey": "stage.gucheng_night.subtitle",
    "briefKey": "stage.gucheng_night.brief",
    "playerGold": 1988,
    "playerProvisions": 1272,
    "enemyBudget": 1520,
    "allowedDoctrines": [
      "DECEPTIVE_TRAP",
      "HAMMER_AND_ANVIL"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      "...T.....T....###.......",
      "..............#S........",
      "......^......M#.........",
      "..............G......^..",
      ".............M#.........",
      "...T.........M#S........",
      ".............M#.........",
      "........^....M#.........",
      "...T.........M#.........",
      ".............M#S........",
      "..............G......^..",
      "......^......M#.........",
      "..............#.........",
      "...T.....T....###......."
    ],
    "campaign": {
      "chapter": 5,
      "order": 21,
      "commanderKey": null,
      "winKey": "stage.gucheng_night.win",
      "lossKey": "stage.gucheng_night.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "HORSE_ARCHER",
          "ARCHER",
          "ENGINEER",
          "GENERAL",
          "SIEGE_RAM",
          "SIEGE_TOWER",
          "TREBUCHET",
          "GREAT_CROSSBOW"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "FIRE_ATTACK",
          "NIGHT_RAID",
          "FEIGNED_RETREAT",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "NO_SCOUTS_FAST_80",
        "descKey": "seal3.gucheng_night"
      },
      "targetWinRate": 0.5,
      "aiProfile": {
        "commanderStyle": "NIGHT_AMBUSH",
        "maxChaseGateGuard": 2,
        "sallyDelaySec": 12,
        "reserveGateHpPct": 0.65,
        "feintCount": 1,
        "ambushHoldDist": 3.5
      },
      "mechanics": [
        {
          "type": "NIGHT_MIST",
          "sightRadius": 3.5,
          "rangedRangeMult": 0.8
        }
      ],
      "objective": {
        "type": "BURN_GRANARIES",
        "granaries": [
          {
            "col": 18,
            "row": 3,
            "hp": 1080
          },
          {
            "col": 18,
            "row": 7,
            "hp": 1080
          },
          {
            "col": 18,
            "row": 10,
            "hp": 1080
          }
        ]
      }
    }
  },
  {
    "id": "chengfu_chase",
    "nameKey": "stage.chengfu_chase.name",
    "subtitleKey": "stage.chengfu_chase.subtitle",
    "briefKey": "stage.chengfu_chase.brief",
    "playerGold": 1808,
    "playerProvisions": 1157,
    "enemyBudget": 2300,
    "allowedDoctrines": [
      "DECEPTIVE_TRAP",
      "XIANG_YU_VANGUARD"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      ".TTT.........#..........",
      ".............#S.........",
      "......^......#.....^....",
      "........................",
      "........................",
      "...T.........#S.........",
      ".............#..........",
      ".............#..........",
      "...T.........#..........",
      "........................",
      "........................",
      "......^......#.....^....",
      ".............#..........",
      ".TTT.........#.........."
    ],
    "campaign": {
      "chapter": 5,
      "order": 22,
      "commanderKey": null,
      "winKey": "stage.chengfu_chase.win",
      "lossKey": "stage.chengfu_chase.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "HORSE_ARCHER",
          "ARCHER",
          "ENGINEER",
          "GENERAL",
          "SIEGE_RAM",
          "SIEGE_TOWER",
          "TREBUCHET",
          "GREAT_CROSSBOW"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "FIRE_ATTACK",
          "NIGHT_RAID",
          "FEIGNED_RETREAT",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "ZERO_ARCHER_LOSS_TO_FLANK",
        "descKey": "seal3.chengfu_chase"
      },
      "targetWinRate": 0.5,
      "aiProfile": {
        "commanderStyle": "REARGUARD_PINCER",
        "maxChaseGateGuard": 2,
        "sallyDelaySec": 10,
        "reserveGateHpPct": 0,
        "feintCount": 2,
        "ambushHoldDist": 3.4
      },
      "mechanics": [
        {
          "type": "CALTROPS",
          "hurtsBothCavalry": true,
          "clearTimeSec": 2.5,
          "cavDamage": 24,
          "cavMoraleShock": 12,
          "slowSec": 4,
          "slowMult": 0.4,
          "tiles": [
            {
              "col": 13,
              "row": 3
            },
            {
              "col": 13,
              "row": 10
            },
            {
              "col": 11,
              "row": 7
            }
          ]
        },
        {
          "type": "REINFORCEMENTS",
          "trigger": "TIMER",
          "tick": 750,
          "spawns": [
            {
              "unitType": "CAVALRY",
              "col": 23,
              "row": 0
            },
            {
              "unitType": "CAVALRY",
              "col": 23,
              "row": 13
            },
            {
              "unitType": "CAVALRY",
              "col": 14,
              "row": 0
            }
          ]
        }
      ],
      "objective": {
        "type": "SURVIVE_RELIEF",
        "surviveSeconds": 260
      }
    }
  },
  {
    "id": "dongcheng_mist",
    "nameKey": "stage.dongcheng_mist.name",
    "subtitleKey": "stage.dongcheng_mist.subtitle",
    "briefKey": "stage.dongcheng_mist.brief",
    "playerGold": 2057,
    "playerProvisions": 1316,
    "enemyBudget": 3040,
    "allowedDoctrines": [
      "KILL_ZONE",
      "XIANG_YU_VANGUARD"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      ".TTT....^.....###.......",
      ".T............#S........",
      ".T...........M#.........",
      "..............G......^..",
      ".............M#.........",
      "...T....^....M#S........",
      ".............M#.........",
      ".............M#.........",
      "...T....^....M#.........",
      ".............M#S........",
      "..............G......^..",
      ".T...........M#.........",
      ".T............#.........",
      ".TTT....^.....###......."
    ],
    "campaign": {
      "chapter": 5,
      "order": 23,
      "commanderKey": null,
      "winKey": "stage.dongcheng_mist.win",
      "lossKey": "stage.dongcheng_mist.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "HORSE_ARCHER",
          "ARCHER",
          "ENGINEER",
          "GENERAL",
          "SIEGE_RAM",
          "SIEGE_TOWER",
          "TREBUCHET",
          "GREAT_CROSSBOW"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "FIRE_ATTACK",
          "NIGHT_RAID",
          "FEIGNED_RETREAT",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "AMBUSH_AND_MAX_3_LOSSES",
        "descKey": "seal3.dongcheng_mist"
      },
      "targetWinRate": 0.45,
      "aiProfile": {
        "commanderStyle": "LIT_KILLBOX_MIST",
        "maxChaseGateGuard": 1.8,
        "sallyDelaySec": 14,
        "reserveGateHpPct": 0.7,
        "feintCount": 1,
        "ambushHoldDist": 3.5
      },
      "mechanics": [
        {
          "type": "NIGHT_MIST",
          "sightRadius": 3.5,
          "rangedRangeMult": 0.8
        },
        {
          "type": "FIRE_ZONE",
          "trigger": "TIMER",
          "igniteTick": 30,
          "durationSec": 150,
          "spreadSteps": 0,
          "lightRadius": 3,
          "tiles": [
            {
              "col": 11,
              "row": 3
            },
            {
              "col": 11,
              "row": 10
            }
          ]
        }
      ],
      "objective": {
        "type": "ESCORT_TRAIN",
        "targetPos": {
          "col": 20,
          "row": 7,
          "radius": 1.8
        }
      }
    }
  },
  {
    "id": "gaixia",
    "nameKey": "stage.gaixia.name",
    "subtitleKey": "stage.gaixia.subtitle",
    "briefKey": "stage.gaixia.brief",
    "playerGold": 2891,
    "playerProvisions": 1850,
    "enemyBudget": 3340,
    "allowedDoctrines": [
      "XIANG_YU_VANGUARD",
      "IRON_WALL",
      "KILL_ZONE",
      "HAMMER_AND_ANVIL",
      "DECEPTIVE_TRAP"
    ],
    "flagPos": {
      "col": 21,
      "row": 7
    },
    "mapRows": [
      ".TTTTT.....T.####.......",
      ".TTT.........#S.........",
      ".TTT....^....#..........",
      "........^....G.....##...",
      ".............#.....#....",
      "~....T.......#S....#S...",
      "~............#.....G....",
      "~.......^....#.....#....",
      "~....T.......#.....#....",
      ".............#S....#S...",
      "........^....G.....##...",
      ".TTT....^....#..........",
      ".TTT.........#..........",
      ".TTTTT.....T.####......."
    ],
    "campaign": {
      "chapter": 5,
      "order": 24,
      "commanderKey": "commander.xiang_yu.name",
      "winKey": "stage.gaixia.win",
      "lossKey": "stage.gaixia.loss",
      "unlocks": {
        "units": [
          "INFANTRY",
          "SPEARMEN",
          "HEAVY_SHIELD",
          "SHOCK_SWORDS",
          "CAVALRY",
          "HORSE_ARCHER",
          "ARCHER",
          "ENGINEER",
          "GENERAL",
          "SIEGE_RAM",
          "SIEGE_TOWER",
          "TREBUCHET",
          "GREAT_CROSSBOW"
        ],
        "stratagems": [
          "DECOY",
          "AMBUSH",
          "CHU_SONGS",
          "FIRE_ATTACK",
          "NIGHT_RAID",
          "FEIGNED_RETREAT",
          "CUT_WATER"
        ],
        "scouts": true,
        "besiege": true
      },
      "seal3": {
        "id": "CHU_SONGS_AFTER_BREACH",
        "descKey": "seal3.gaixia"
      },
      "targetWinRate": 0.45,
      "aiProfile": {
        "commanderStyle": "XIANG_YU_LAST_STAND",
        "maxChaseGateGuard": 2,
        "sallyDelaySec": 14,
        "reserveGateHpPct": 0.7,
        "feintCount": 1,
        "ambushHoldDist": 3.6,
        "lastStandThreshold": 0.35
      },
      "mechanics": [
        {
          "type": "WATCHTOWER",
          "towers": [
            {
              "col": 16,
              "row": 7,
              "hp": 200,
              "revealRadius": 5.6,
              "archerRangeBonus": 0.15
            }
          ]
        },
        {
          "type": "REINFORCEMENTS",
          "trigger": "GATE_BREACH",
          "tick": 1650,
          "spawns": [
            {
              "unitType": "CAVALRY",
              "col": 23,
              "row": 2
            },
            {
              "unitType": "CAVALRY",
              "col": 23,
              "row": 11
            },
            {
              "unitType": "INFANTRY",
              "col": 19,
              "row": 7
            }
          ]
        }
      ],
      "objective": {
        "type": "TAKE_TENT"
      }
    }
  }
];
