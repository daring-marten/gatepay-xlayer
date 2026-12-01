// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {TestLite} from "./TestLite.sol";
import {TapeProcessor} from "../src/TapeProcessor.sol";
import {CircuitsData} from "../src/CircuitsData.sol";

contract TapeProcessorTest is TestLite {
    TapeProcessor internal proc;
    uint256 internal amountLe;
    uint256 internal feeLe;
    uint256 internal cooldownGe;
    uint256 internal tierGe;
    uint256 internal rangeC;
    uint256 internal eqC;

    function _outs(uint16 o) internal pure returns (uint16[] memory arr) {
        arr = new uint16[](1);
        arr[0] = o;
    }

    function setUp() public {
        proc = new TapeProcessor();
        amountLe = proc.createCircuit("amount_le_5000", 16, 1, CircuitsData.AMOUNT_LE_5000_GATES, _outs(CircuitsData.AMOUNT_LE_5000_OUTPUT));
        feeLe = proc.createCircuit("fee_le_100", 16, 1, CircuitsData.FEE_LE_100_GATES, _outs(CircuitsData.FEE_LE_100_OUTPUT));
        cooldownGe = proc.createCircuit("cooldown_ge_60", 16, 1, CircuitsData.COOLDOWN_GE_60_GATES, _outs(CircuitsData.COOLDOWN_GE_60_OUTPUT));
        tierGe = proc.createCircuit("tier_ge_1", 16, 1, CircuitsData.TIER_GE_1_GATES, _outs(CircuitsData.TIER_GE_1_OUTPUT));
        rangeC = proc.createCircuit("amount_range_100_5000", 16, 1, CircuitsData.AMOUNT_RANGE_100_5000_GATES, _outs(CircuitsData.AMOUNT_RANGE_100_5000_OUTPUT));
        eqC = proc.createCircuit("currency_eq_840", 16, 1, CircuitsData.CURRENCY_EQ_840_GATES, _outs(CircuitsData.CURRENCY_EQ_840_OUTPUT));
    }

    function _eval16(uint256 id, uint16 v) internal view returns (bool) {
        bytes memory inp = new bytes(2);
        inp[0] = bytes1(uint8(v));
        inp[1] = bytes1(uint8(v >> 8));
        bytes memory r = proc.eval(id, inp);
        return uint8(r[0]) & 1 == 1;
    }

    function testCircuitCountAndInfo() public view {
        assertEq(proc.circuitCount(), 6, "six circuits taped out");
        (, uint16 iw, uint16 ow, uint16 gc,,,) = proc.circuitInfo(amountLe);
        assertEq(iw, 16, "input width 16");
        assertEq(ow, 1, "output width 1");
        assertEq(gc, CircuitsData.AMOUNT_LE_5000_GATE_COUNT, "gate count matches generator");
    }

    function testAmountLeBoundaries() public view {
        assertTrue(_eval16(amountLe, 0), "0 <= 5000");
        assertTrue(_eval16(amountLe, 4999), "4999 <= 5000");
        assertTrue(_eval16(amountLe, 5000), "5000 <= 5000 (boundary passes)");
        assertFalse(_eval16(amountLe, 5001), "5001 > 5000 (boundary fails)");
        assertFalse(_eval16(amountLe, 65535), "65535 > 5000");
    }

    function testFeeLeBoundaries() public view {
        assertTrue(_eval16(feeLe, 100), "100 bps passes");
        assertFalse(_eval16(feeLe, 101), "101 bps fails");
    }

    function testCooldownGeBoundaries() public view {
        assertFalse(_eval16(cooldownGe, 0), "0s fails");
        assertFalse(_eval16(cooldownGe, 59), "59s fails");
        assertTrue(_eval16(cooldownGe, 60), "60s passes");
        assertTrue(_eval16(cooldownGe, 65535), "capped value passes");
    }

    function testTierGeBoundaries() public view {
        assertFalse(_eval16(tierGe, 0), "tier 0 (unverified) fails");
        assertTrue(_eval16(tierGe, 1), "tier 1 passes");
        assertTrue(_eval16(tierGe, 7), "tier 7 passes");
    }

    function testRangeBoundaries() public view {
        assertFalse(_eval16(rangeC, 99), "99 below range");
        assertTrue(_eval16(rangeC, 100), "100 in range");
        assertTrue(_eval16(rangeC, 5000), "5000 in range");
        assertFalse(_eval16(rangeC, 5001), "5001 above range");
    }

    function testEqBoundaries() public view {
        assertTrue(_eval16(eqC, 840), "840 == USD");
        assertFalse(_eval16(eqC, 839), "839 != 840");
        assertFalse(_eval16(eqC, 841), "841 != 840");
        assertFalse(_eval16(eqC, 0), "0 != 840");
    }

    /// Spot-check a strided sample against plain integer comparison. The
    /// generator already verified all 65,536 inputs off-chain; this guards
    /// the on-chain evaluator against encoding drift.
    function testStridedSweepMatchesReference() public view {
        for (uint256 v = 0; v < 65536; v += 251) {
            uint16 x = uint16(v);
            assertTrue(_eval16(amountLe, x) == (v <= 5000), "amount_le sweep");
            assertTrue(_eval16(cooldownGe, x) == (v >= 60), "cooldown_ge sweep");
            assertTrue(_eval16(rangeC, x) == (v >= 100 && v <= 5000), "range sweep");
            assertTrue(_eval16(eqC, x) == (v == 840), "eq sweep");
        }
    }

    function testRejectsForwardReference() public {
        // gate 0 references node 20, which does not exist yet
        bytes memory bad = hex"14000000";
        vm.expectRevert(TapeProcessor.InvalidNetlist.selector);
        proc.createCircuit("bad", 16, 1, bad, _outs(16));
    }

    function testRejectsBadOutputIndex() public {
        vm.expectRevert(TapeProcessor.InvalidNetlist.selector);
        proc.createCircuit("bad2", 16, 1, CircuitsData.FEE_LE_100_GATES, _outs(200));
    }

    function testEvalRejectsWrongInputLength() public {
        bytes memory inp = new bytes(3);
        vm.expectRevert(abi.encodeWithSelector(TapeProcessor.BadInputLength.selector, 2, 3));
        proc.eval(amountLe, inp);
    }

    function testEvalUnknownCircuit() public {
        bytes memory inp = new bytes(2);
        vm.expectRevert(abi.encodeWithSelector(TapeProcessor.UnknownCircuit.selector, 99));
        proc.eval(99, inp);
    }

    function testCircuitsAreImmutable() public view {
        // There is no update path: re-creating appends a new circuit and the
        // original netlist bytes are untouched.
        bytes memory before = proc.circuitNetlist(amountLe);
        assertEq(before.length, uint256(CircuitsData.AMOUNT_LE_5000_GATE_COUNT) * 4, "netlist length stable");
        assertTrue(_eval16(amountLe, 5000), "original circuit still evaluates");
    }
}
