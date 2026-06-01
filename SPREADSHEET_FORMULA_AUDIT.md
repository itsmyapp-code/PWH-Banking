# Spreadsheet Formula Audit

Source workbook:
- C:\Users\mcozens\Desktop\Working on Documents\PWH\PWH Banking Sheet v14 - Template - NEW WITH SERVICE CHARGE.xlsx

Extraction date:
- 2026-06-01

## Sheet Summary

- EOD Rec: 0 formulas found
- Reception Banking: 0 formulas found
- Income Control: 0 formulas found
- Till Takings: 0 formulas found
- Salon: 18 formulas found
- Data: 0 formulas found

## Salon Sheet Formulas Detected

- B1 = 'EOD Rec'!B1
- B2 = 'EOD Rec'!B2
- E5 = SUM(C5:D5)
- L5 = SUM(F5:J5)-K5
- D7 = E5
- D8 = L5
- D9 = D8-D7
- G9 = C5+D9-SUMIFS($D$14:$D$28,$E$14:$E$28,G8)-SUMIFS($I$14:$I$28,$J$14:$J$28,G8)
- H9 = D5-SUMIFS($D$14:$D$28,$E$14:$E$28,H8)-SUMIFS($I$14:$I$28,$J$14:$J$28,H8)
- I9 = SUM(G9:H9)
- P19 = SUM(P4:P13)
- Q19 = SUM(Q4:Q13)
- R19 = SUM(R4:R13)
- P24 = F5+P19
- Q24 = G5+Q19
- R24 = H5+R19
- D29 = SUM(D14:D28)
- I29 = SUM(I14:I28)

## Notes

- The workbook appears to be mostly value-driven in its current saved state, with explicit formulas concentrated in the Salon sheet.
- App logic in engine.js currently handles the key daily balancing and voucher allocation math used in the workflow.
- Additional Salon-screen specific calculations can be implemented directly in the app if you want the Salon tab to mirror these exact 18 formulas cell-by-cell.
