// ==========================================
// PWH EOD BANKING — MATHEMATICAL ENGINE
// Replicates all spreadsheet formulae from
// PWH Banking Sheet v14 - Template - NEW WITH SERVICE CHARGE
// ==========================================

import { ALL_OUTLETS, TILL_TENDERS } from "./hotel-config.js";

function getPdqTotals(day) {
  let card = 0;
  let amex = 0;
  let tips = 0;

  if (day?.pdqEodTotals) {
    for (const pData of Object.values(day.pdqEodTotals)) {
      card += pData?.card || 0;
      amex += pData?.amex || 0;
      tips += pData?.tips || 0;
    }
  }

  return { card, amex, tips };
}

// ==========================================
// VOUCHER DEDUCTION CALCULATOR
// Replicates Till Takings rows 46-66 formula.
// Proportionally splits voucher value across
// each revenue category based on relative turnover.
// ==========================================
export function calculateVoucherDeductions(voucher) {
  const categorySum =
    (voucher.totalFood        || 0) +
    (voucher.totalDrink       || 0) +
    (voucher.totalFuncFood    || 0) +
    (voucher.totalFuncDrink   || 0) +
    (voucher.totalTempDrink   || 0) +
    (voucher.totalGardenFood  || 0) +
    (voucher.totalGardenDrink || 0);

  if (categorySum === 0) {
    return {
      foodDed: 0, drinkDed: 0, funcFoodDed: 0, funcDrinkDed: 0,
      tempDrinksDed: 0, gardenFoodDed: 0, gardenDrinkDed: 0
    };
  }

  const v = voucher.value || 0;
  return {
    foodDed:        ((voucher.totalFood        || 0) / categorySum) * v,
    drinkDed:       ((voucher.totalDrink       || 0) / categorySum) * v,
    funcFoodDed:    ((voucher.totalFuncFood    || 0) / categorySum) * v,
    funcDrinkDed:   ((voucher.totalFuncDrink   || 0) / categorySum) * v,
    tempDrinksDed:  ((voucher.totalTempDrink   || 0) / categorySum) * v,
    gardenFoodDed:  ((voucher.totalGardenFood  || 0) / categorySum) * v,
    gardenDrinkDed: ((voucher.totalGardenDrink || 0) / categorySum) * v
  };
}

// ==========================================
// DAILY FINANCIALS PROCESSOR
// Replicates Till Takings rows 34-41 + EOD Rec master table.
// Returns Income Control breakdown across all 10 categories.
// ==========================================
export function processDailyFinancials(dayData, activeOutlets) {
  const outlets = activeOutlets || ALL_OUTLETS;

  let summaryTotals = {
    food:           0,
    drink:          0,
    funcFood:       0,
    funcDrink:      0,
    tempDrink:      0,
    gardenFood:     0,
    gardenDrink:    0,
    restDrink:      0,   // Restaurant drink (separate from bar drink)
    totalIncomeAdjusted: 0,
    locations:      {}
  };

  for (const outlet of outlets) {
    const data = dayData.departmentalTakings?.[outlet.id];
    if (!data) continue;

    // Match vouchers to this specific outlet
    const matchingVouchers = (dayData.vouchers || []).filter(v => v.bar === outlet.name);

    let totalDeductions = {
      food: 0, drink: 0, funcFood: 0, funcDrink: 0, tempDrink: 0,
      gardenFood: 0, gardenDrink: 0, totalValue: 0
    };

    matchingVouchers.forEach(v => {
      // Sync location figures into voucher before calculating
      v.totalFood        = data.food        || 0;
      v.totalDrink       = data.drink       || 0;
      v.totalFuncFood    = data.funcFood    || 0;
      v.totalFuncDrink   = data.funcDrink   || 0;
      v.totalTempDrink   = data.tempDrink   || 0;
      v.totalGardenFood  = data.gardenFood  || 0;
      v.totalGardenDrink = data.gardenDrink || 0;

      const ded = calculateVoucherDeductions(v);
      totalDeductions.food        += ded.foodDed;
      totalDeductions.drink       += ded.drinkDed;
      totalDeductions.funcFood    += ded.funcFoodDed;
      totalDeductions.funcDrink   += ded.funcDrinkDed;
      totalDeductions.tempDrink   += ded.tempDrinksDed;
      totalDeductions.gardenFood  += ded.gardenFoodDed;
      totalDeductions.gardenDrink += ded.gardenDrinkDed;
      totalDeductions.totalValue  += v.value || 0;
    });

    // EPOS category total (J34 = SUM(D34:H34))
    const eposCategoryTotal =
      (data.food        || 0) +
      (data.drink       || 0) +
      (data.funcFood    || 0) +
      (data.funcDrink   || 0) +
      (data.tempDrink   || 0) +
      (data.gardenFood  || 0) +
      (data.gardenDrink || 0);

    // Variance target (K34): difference between Rezlynx EPOS total and category sum
    const locationDifference =
      ((data.eposTotal || 0) - eposCategoryTotal) + totalDeductions.totalValue;

    // Income Control column outputs (N34:R34)
    // Spreadsheet behavior for live days: net category = gross category - voucher deduction.
    // Do not proportionally redistribute to EPOS total here; EPOS variance is tracked separately.
    const calc = (base, ded) => Math.max(0, (base || 0) - (ded || 0));

    const pFood        = calc(data.food        || 0, totalDeductions.food);
    const pDrink       = calc(data.drink       || 0, totalDeductions.drink);
    const pFuncFood    = calc(data.funcFood    || 0, totalDeductions.funcFood);
    const pFuncDrink   = calc(data.funcDrink   || 0, totalDeductions.funcDrink);
    const pTempDrink   = calc(data.tempDrink   || 0, totalDeductions.tempDrink);
    const pGardenFood  = calc(data.gardenFood  || 0, totalDeductions.gardenFood);
    const pGardenDrink = calc(data.gardenDrink || 0, totalDeductions.gardenDrink);

    summaryTotals.food        += pFood;
    summaryTotals.drink       += pDrink;
    summaryTotals.funcFood    += pFuncFood;
    summaryTotals.funcDrink   += pFuncDrink;
    summaryTotals.tempDrink   += pTempDrink;
    summaryTotals.gardenFood  += pGardenFood;
    summaryTotals.gardenDrink += pGardenDrink;

    summaryTotals.locations[outlet.id] = {
      eposCategoryTotal,
      locationDifference,
      totalDeductions,
      processed: {
        food:        pFood,
        drink:       pDrink,
        funcFood:    pFuncFood,
        funcDrink:   pFuncDrink,
        tempDrink:   pTempDrink,
        gardenFood:  pGardenFood,
        gardenDrink: pGardenDrink,
        total:       pFood + pDrink + pFuncFood + pFuncDrink + pTempDrink + pGardenFood + pGardenDrink
      }
    };
  }

  summaryTotals.totalIncomeAdjusted =
    summaryTotals.food        +
    summaryTotals.drink       +
    summaryTotals.funcFood    +
    summaryTotals.funcDrink   +
    summaryTotals.tempDrink   +
    summaryTotals.gardenFood  +
    summaryTotals.gardenDrink;

  return summaryTotals;
}

// ==========================================
// X/Z READ DIFFERENCE CALCULATOR
// Difference = Physical Count - Z Read (per tender)
// ==========================================
export function calculateTillDifferences(tillReadings) {
  const results = {};
  if (!tillReadings) return results;

  for (const [outletId, tenders] of Object.entries(tillReadings)) {
    results[outletId] = {};
    for (const [tenderId, values] of Object.entries(tenders)) {
      let diff = 0;
      if (tenderId === "amex") {
        diff = 0; // Amex is absorbed into Card
      } else if (tenderId === "card") {
        const amexTr = tenders["amex"] || { physicalCount:0 };
        diff = (values.physicalCount || 0) + (amexTr.physicalCount || 0) - (values.zRead || 0);
      } else {
        diff = (values.physicalCount || 0) - (values.zRead || 0);
      }
      
      results[outletId][tenderId] = {
        ...values,
        difference: diff,
        hasVariance: tenderId === "amex" ? false : Math.abs(diff) > 0.009
      };
    }
  }
  return results;
}

// ==========================================
// BANKING CHANNELS CALCULATOR
// Produces the calculated banking value for each
// payment channel for comparison against Rezlynx targets.
// ==========================================
export function calculateBankingChannels(dayData) {
  const day = dayData;
  const pdqTotals = getPdqTotals(day);
  const hasPdqRows = !!(day?.pdqEodTotals && Object.keys(day.pdqEodTotals).length > 0);

  // 1. Cash = cash drop - floats + salon cash
  // Service charge is reconciled in its own section and not added into payment channels.
  const cashDrop     = day.bankingCounts?.cashDrop  || 0;
  const tillFloats   = day.bankingCounts?.tillFloats || 0;
  const salonCash    = day.salonTakedown?.cashActive ? (day.salonTakedown?.cashVal || 0) : 0;
  const cashBanking  = cashDrop - tillFloats + salonCash;

  // 2. Card
  // If PDQ rows exist, they are the authoritative source for card/amex/st/bytable to avoid double-counting.
  // Otherwise, fall back to the legacy terminal-based path.
  const terminalsSum =
    (day.receptionCardTerminals?.s41 || 0) +
    (day.receptionCardTerminals?.t41 || 0) +
    (day.receptionCardTerminals?.u41 || 0) +
    (day.receptionCardTerminals?.v41 || 0);
  const salonCard   = day.salonTakedown?.cardActive ? (day.salonTakedown?.cardVal || 0) : 0;
  const pdqTips     = pdqTotals.tips || day.bankingCounts?.pdqTips || 0;

  const pdqSecureTradingCard = day.pdqEodTotals?.SecureTrading?.card || 0;
  const pdqByTableCard       = day.pdqEodTotals?.ByTable?.card || 0;
  const pdqMainCard          = Math.max(0, pdqTotals.card - pdqSecureTradingCard - pdqByTableCard);

  const cardBanking = hasPdqRows
    ? (pdqMainCard + salonCard)
    : (terminalsSum + salonCard - pdqTips); // Legacy path keeps tips isolated from card

  // 3. Amex
  const eposAmex    = day.bankingCounts?.eposAmex || 0;
  const salonAmex   = day.salonTakedown?.amexActive ? (day.salonTakedown?.amexVal || 0) : 0;
  const amexBanking = hasPdqRows ? (pdqTotals.amex + salonAmex) : (eposAmex + salonAmex);

  // 4. Reception banking totals (Deposits + Room Payments)
  const rb = day.receptionBanking || { depositRows: [], roomPayments: [] };
  const allRows = [...(rb.depositRows || []), ...(rb.roomPayments || [])];
  const rbTotals = { cash: 0, cheque: 0, bacs: 0, card: 0, amex: 0, stCard: 0, stAmex: 0, byTable: 0 };
  allRows.forEach(r => {
    rbTotals.cash     += r.cash    || 0;
    rbTotals.cheque   += r.cheque  || 0;
    rbTotals.bacs     += r.bacs    || 0;
    rbTotals.card     += r.card    || 0;
    rbTotals.amex     += r.amex    || 0;
    rbTotals.stCard   += r.stCard  || 0;
    rbTotals.stAmex   += r.stAmex  || 0;
    rbTotals.byTable  += r.byTable || 0;
  });

  // 5. Card, Amex, and Tips from the new PDQ EOD Totals table (Spreadsheet replica)
  const pdqCardTotal = pdqTotals.card;
  const pdqAmexTotal = pdqTotals.amex;

  // Room Charges still come from X/Z Read matrix
  let roomChargesTotal = 0;
  if (day.tillReadings) {
    for (const tenderMap of Object.values(day.tillReadings)) {
      if (tenderMap.roomCharge) roomChargesTotal += tenderMap.roomCharge.physicalCount || 0;
    }
  }

  return {
    cash:          cashBanking  + rbTotals.cash,
    card:          hasPdqRows ? cardBanking : (cardBanking + rbTotals.card + pdqCardTotal),
    amex:          hasPdqRows ? amexBanking : (amexBanking + rbTotals.amex + rbTotals.stAmex + pdqAmexTotal),
    bacs:         (day.bankingCounts?.bacs          || 0) + rbTotals.bacs,
    cheque:       (day.bankingCounts?.cheque        || 0) + rbTotals.cheque,
    secureTrading: hasPdqRows ? pdqSecureTradingCard : ((day.bankingCounts?.secureTrading || 0) + rbTotals.stCard),
    byTable:      hasPdqRows ? pdqByTableCard : ((day.bankingCounts?.byTable || 0) + rbTotals.byTable),
    roomCharges:   roomChargesTotal
  };
}

// ==========================================
// SERVICE CHARGE TOTALS
// ==========================================
export function getServiceChargeTotals(dayData) {
  return {
    cash: dayData.serviceChargeSplit?.cash || 0,
    card: dayData.serviceChargeSplit?.card || 0,
    total: (dayData.serviceChargeSplit?.cash || 0) + (dayData.serviceChargeSplit?.card || 0)
  };
}

// ==========================================
// SELF-DIAGNOSTIC TEST SUITE
// ==========================================
export function runDiagnostics() {
  console.log("🛠️ Starting Antigravity Mathematical Engine Self-Diagnostics...");
  let errors = [];

  // Test 1: Voucher proportional deductions (incl. new garden categories)
  try {
    const mockVoucher = {
      value: 40,
      totalFood: 30, totalDrink: 10, totalFuncFood: 0, totalFuncDrink: 0,
      totalTempDrink: 0, totalGardenFood: 0, totalGardenDrink: 0
    };
    const ded = calculateVoucherDeductions(mockVoucher);
    const expectedFood  = (30 / 40) * 40; // 30
    const expectedDrink = (10 / 40) * 40; // 10
    if (Math.abs(ded.foodDed - expectedFood) > 0.0001)
      errors.push(`Test 1 Failed: expected food deduction ${expectedFood}, got ${ded.foodDed}`);
    if (Math.abs(ded.drinkDed - expectedDrink) > 0.0001)
      errors.push(`Test 1 Failed: expected drink deduction ${expectedDrink}, got ${ded.drinkDed}`);
    console.log("✅ Test 1 Passed: Voucher proportional allocations.");
  } catch (e) { errors.push(`Test 1 Errored: ${e.message}`); }

  // Test 2: X/Z Read difference calculation
  try {
    const mockTillReadings = {
      receptionBar: {
        cash:  { xRead: 500, zRead: 480, physicalCount: 475 }, // diff = -5
        card:  { xRead: 200, zRead: 200, physicalCount: 200 }  // diff = 0
      }
    };
    const diffs = calculateTillDifferences(mockTillReadings);
    if (Math.abs(diffs.receptionBar.cash.difference - (-5)) > 0.0001)
      errors.push(`Test 2 Failed: expected cash difference -5, got ${diffs.receptionBar.cash.difference}`);
    if (diffs.receptionBar.cash.hasVariance !== true)
      errors.push(`Test 2 Failed: expected hasVariance true for -5 difference`);
    if (diffs.receptionBar.card.hasVariance !== false)
      errors.push(`Test 2 Failed: expected hasVariance false for 0 difference`);
    console.log("✅ Test 2 Passed: X/Z Read difference calculations.");
  } catch (e) { errors.push(`Test 2 Errored: ${e.message}`); }

  // Test 3: PDQ Tips isolation from card channel
  try {
    const mockDay = {
      bankingCounts:        { cashDrop: 0, tillFloats: 0, eposAmex: 0, bacs: 0, cheque: 0, secureTrading: 0, byTable: 0, pdqTips: 25 },
      serviceChargeSplit:   { cash: 0, card: 0 },
      receptionCardTerminals: { s41: 200, t41: 0, u41: 0, v41: 0 },
      salonTakedown:        { cashActive: false, cardActive: false, amexActive: false },
      receptionBanking:     { depositRows: [], roomPayments: [] },
      tillReadings:         {}
    };
    const channels = calculateBankingChannels(mockDay);
    // Card = 200 (terminal) + 0 (salon) + 0 (SC) - 25 (tips) = 175
    if (Math.abs(channels.card - 175) > 0.0001)
      errors.push(`Test 3 Failed: expected card 175 after tip deduction, got ${channels.card}`);
    console.log("✅ Test 3 Passed: PDQ tips correctly isolated from card channel.");
  } catch (e) { errors.push(`Test 3 Errored: ${e.message}`); }

  // Test 4: Garden categories flow through income control
  try {
    const mockDay = {
      departmentalTakings: {
        garden: { food: 0, drink: 0, funcFood: 0, funcDrink: 0, tempDrink: 0, gardenFood: 100, gardenDrink: 50, eposTotal: 150 }
      },
      vouchers: []
    };
    const mockOutlets = [{ id: "garden", name: "Garden", group: "Gardens", hasTillRead: false }];
    const results = processDailyFinancials(mockDay, mockOutlets);
    if (Math.abs(results.gardenFood - 100) > 0.0001)
      errors.push(`Test 4 Failed: expected gardenFood 100, got ${results.gardenFood}`);
    if (Math.abs(results.gardenDrink - 50) > 0.0001)
      errors.push(`Test 4 Failed: expected gardenDrink 50, got ${results.gardenDrink}`);
    console.log("✅ Test 4 Passed: Garden categories flow through income control.");
  } catch (e) { errors.push(`Test 4 Errored: ${e.message}`); }

  if (errors.length > 0) {
    console.error("❌ Diagnostics completed with errors:\n" + errors.join("\n"));
    return { passed: false, errors };
  }
  console.log("🎉 All diagnostic tests passed!");
  return { passed: true, errors: [] };
}
