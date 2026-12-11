export default async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    try {
        const dbURL = "https://canvas-live-result-default-rtdb.firebaseio.com";

        const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
        const yyyy = now.getFullYear();
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        const dd = String(now.getDate()).padStart(2, '0');
        const todayStr = `${yyyy}-${mm}-${dd}`;

        let currentHour = now.getHours();
        let currentMinute = now.getMinutes();

        if (currentHour > 22 || (currentHour === 22 && currentMinute > 0)) {
            return res.status(200).json({ success: false, message: "Market Closed for today." });
        }

        let slots = [];
        for (let h = 9; h <= 22; h++) {
            for (let m = 0; m < 60; m += 15) {
                if (h === 22 && m > 0) break;
                let hh = h > 12 ? h - 12 : h;
                let ampm = h >= 12 ? 'PM' : 'AM';
                let t = hh + ":" + (m === 0 ? '00' : m) + " " + ampm;
                slots.push(t);
            }
        }

        let checkTime = new Date(now.getTime() + 120000);

        let activeSlot = slots[0];
        for (let i = 0; i < slots.length; i++) {
            let [t, ampm] = slots[i].split(' ');
            let [h, m] = t.split(':').map(Number);
            if (ampm === 'PM' && h < 12) h += 12;
            if (ampm === 'AM' && h === 12) h = 0;

            let slotTime = new Date(now);
            slotTime.setHours(h, m, 0, 0);

            if (checkTime >= slotTime) {
                activeSlot = slots[i];
            } else {
                break;
            }
        }

        const checkRes = await fetch(`${dbURL}/results/${todayStr}/${encodeURIComponent(activeSlot)}.json`);
        const existingData = await checkRes.json();

        if (existingData && existingData.manualOverride) {
            return res.status(200).json({
                success: true,
                message: "Manual override active for this slot. Skipping auto-generation.",
                slot: activeSlot
            });
        }

        const [allSnap, aSnap, bSnap, cSnap, overrideSnap] = await Promise.all([
            fetch(`${dbURL}/blocked_numbers_ALL.json`).then(r => r.json()).catch(() => null),
            fetch(`${dbURL}/blocked_numbers_A.json`).then(r => r.json()).catch(() => null),
            fetch(`${dbURL}/blocked_numbers_B.json`).then(r => r.json()).catch(() => null),
            fetch(`${dbURL}/blocked_numbers_C.json`).then(r => r.json()).catch(() => null),
            fetch(`${dbURL}/pending_override.json`).then(r => r.json()).catch(() => null)
        ]);

        function extractKeys(obj) {
            if (!obj || typeof obj !== 'object') return [];
            return Object.keys(obj)
                .filter(k => obj[k] !== null && obj[k] !== false)
                .map(k => String(k).replace(/\D/g, '').trim())
                .filter(Boolean);
        }

        const blockedListALL = extractKeys(allSnap);
        const blockedListA = extractKeys(aSnap);
        const blockedListB = extractKeys(bSnap);
        const blockedListC = extractKeys(cSnap);

        function getPermutations(numStr) {
            let clean = String(numStr || '').replace(/\D/g, '').trim();
            let results = new Set();
            if (!clean) return [];

            if (clean.length === 1) {
                results.add(clean);
            } else if (clean.length === 2) {
                results.add(clean);
                results.add(clean[1] + clean[0]);
            } else {
                let arr = clean.slice(0, 3).split('');
                function permute(a, m = []) {
                    if (a.length === 0) {
                        results.add(m.join(''));
                    } else {
                        for (let i = 0; i < a.length; i++) {
                            let curr = a.slice();
                            let next = curr.splice(i, 1);
                            permute(curr, m.concat(next));
                        }
                    }
                }
                permute(arr);
            }
            return Array.from(results);
        }

        function matchesSingleRule(cleanNum, rule) {
            if (!rule) return false;
            if (rule.length === 3) return cleanNum === rule;
            if (rule.length === 1) return cleanNum.includes(rule);
            if (rule.length === 2) {
                let d1 = rule[0], d2 = rule[1];
                if (cleanNum.startsWith(rule) || cleanNum.startsWith(d2 + d1)) return true;
                if (cleanNum.endsWith(rule) || cleanNum.endsWith(d2 + d1)) return true;
                if ((cleanNum[0] === d1 && cleanNum[2] === d2) || (cleanNum[0] === d2 && cleanNum[2] === d1)) return true;
            }
            return false;
        }

        function isListBlockingNumber(cleanNum, candidatePerms, list) {
            return list.some(raw => {
                const blockedPerms = getPermutations(raw);
                return blockedPerms.some(bPerm => {
                    if (bPerm.length === 3) {
                        return candidatePerms.includes(bPerm);
                    }
                    return matchesSingleRule(cleanNum, bPerm);
                });
            });
        }

        function isNumberBlocked(numStr, col) {
            const cleanNum = String(numStr).replace(/\D/g, '').padStart(3, '0').slice(-3);
            const candidatePerms = getPermutations(cleanNum);

            if (isListBlockingNumber(cleanNum, candidatePerms, blockedListALL)) return true;
            if (col === 'A' && isListBlockingNumber(cleanNum, candidatePerms, blockedListA)) return true;
            if (col === 'B' && isListBlockingNumber(cleanNum, candidatePerms, blockedListB)) return true;
            if (col === 'C' && isListBlockingNumber(cleanNum, candidatePerms, blockedListC)) return true;

            return false;
        }

        function generateValidNumber(col) {
            let numStr = '000';
            let attempts = 0;

            do {
                let randNum = Math.floor(Math.random() * 1000);
                numStr = String(randNum).padStart(3, '0');
                attempts++;
            } while (isNumberBlocked(numStr, col) && attempts < 2000);

            if (isNumberBlocked(numStr, col)) {
                for (let n = 0; n < 1000; n++) {
                    let candidate = String(n).padStart(3, '0');
                    if (!isNumberBlocked(candidate, col)) {
                        return candidate;
                    }
                }
            }

            return numStr;
        }

        let finalResultData = existingData;
        let usedOverride = false;

        if (!existingData || !existingData.A) {
            const hasValidOverride =
                overrideSnap &&
                overrideSnap.A !== undefined && overrideSnap.A !== null && String(overrideSnap.A).trim() !== '' &&
                overrideSnap.B !== undefined && overrideSnap.B !== null && String(overrideSnap.B).trim() !== '' &&
                overrideSnap.C !== undefined && overrideSnap.C !== null && String(overrideSnap.C).trim() !== '';

            if (hasValidOverride) {
                const ovA = String(overrideSnap.A).replace(/\D/g, '').padStart(3, '0').slice(-3);
                const ovB = String(overrideSnap.B).replace(/\D/g, '').padStart(3, '0').slice(-3);
                const ovC = String(overrideSnap.C).replace(/\D/g, '').padStart(3, '0').slice(-3);

                // Fix override set kiya gaya hai to blocked list hataye bina bhi yahi number aayega
                finalResultData = {
                    A: ovA,
                    B: ovB,
                    C: ovC,
                    manualOverride: true,
                    timestamp: new Date().toISOString()
                };
                usedOverride = true;
            } else {
                finalResultData = {
                    A: generateValidNumber('A'),
                    B: generateValidNumber('B'),
                    C: generateValidNumber('C'),
                    timestamp: new Date().toISOString()
                };
            }

            await fetch(`${dbURL}/results/${todayStr}/${encodeURIComponent(activeSlot)}.json`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(finalResultData)
            });

            if (usedOverride) {
                await fetch(`${dbURL}/pending_override.json`, {
                    method: 'DELETE'
                }).catch(() => {});
            }
        }

        const totalBlockedCount =
            blockedListALL.length + blockedListA.length + blockedListB.length + blockedListC.length;

        return res.status(200).json({
            success: true,
            message: usedOverride
                ? "Fix override result generated and synced successfully."
                : "Result generated and synced successfully at exact time.",
            slot: activeSlot,
            usedOverride,
            blockedCount: totalBlockedCount,
            data: finalResultData
        });

    } catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
}
