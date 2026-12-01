// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {TestLite} from "./TestLite.sol";
import {TapeProcessor} from "../src/TapeProcessor.sol";
import {MockUSD} from "../src/MockUSD.sol";
import {GatePayEscrow} from "../src/GatePayEscrow.sol";
import {CircuitsData} from "../src/CircuitsData.sol";

contract GatePayEscrowTest is TestLite {
    TapeProcessor internal proc;
    MockUSD internal usd;
    GatePayEscrow internal escrow;

    address internal payer = address(0xA11CE);
    address internal payee = address(0xB0B);
    address internal agent = address(0xA6E17);
    address internal feeTo = address(0xFEE5);

    uint256 internal constant T0 = 1_800_000_000;

    function _outs(uint16 o) internal pure returns (uint16[] memory arr) {
        arr = new uint16[](1);
        arr[0] = o;
    }

    function setUp() public {
        vm.warp(T0);
        proc = new TapeProcessor();
        usd = new MockUSD();
        escrow = new GatePayEscrow(address(proc), address(usd), feeTo);

        uint256 c0 = proc.createCircuit("amount_le_5000", 16, 1, CircuitsData.AMOUNT_LE_5000_GATES, _outs(CircuitsData.AMOUNT_LE_5000_OUTPUT));
        uint256 c1 = proc.createCircuit("fee_le_100", 16, 1, CircuitsData.FEE_LE_100_GATES, _outs(CircuitsData.FEE_LE_100_OUTPUT));
        uint256 c2 = proc.createCircuit("cooldown_ge_60", 16, 1, CircuitsData.COOLDOWN_GE_60_GATES, _outs(CircuitsData.COOLDOWN_GE_60_OUTPUT));
        uint256 c3 = proc.createCircuit("tier_ge_1", 16, 1, CircuitsData.TIER_GE_1_GATES, _outs(CircuitsData.TIER_GE_1_OUTPUT));
        uint256[4] memory policy = [c0, c1, c2, c3];
        escrow.setPolicy(policy);
        escrow.lockPolicy();

        // payee registers; owner (this contract) verifies tier 1
        vm.prank(payee);
        escrow.registerPayee("Acme Cloud Services");
        escrow.setTier(payee, 1);

        // payer claims faucet funds and deposits 2,000 tUSD into the vault
        vm.prank(payer);
        usd.faucet();
        vm.prank(payer);
        usd.approve(address(escrow), type(uint256).max);
        vm.prank(payer);
        escrow.deposit(2_000 * 1e6);
    }

    function _invoice(uint256 amount, uint16 feeBps) internal returns (uint256 id) {
        vm.prank(payer);
        id = escrow.createInvoice(payee, amount, feeBps, keccak256("invoice"));
    }

    function testHappyPathPayment() public {
        uint256 id = _invoice(250 * 1e6, 50); // $250.00, 0.50% fee
        vm.prank(agent); // the payer's agent triggers payment
        (bool paid, uint32 bits) = escrow.attemptPay(id);
        assertTrue(paid, "payment should succeed");
        assertEq(bits, 0, "no failed checks");
        // fee = 250 * 50 / 10000 = 1.25 tUSD; net = 248.75
        assertEq(usd.balanceOf(payee), 248_750_000, "payee received net amount");
        assertEq(usd.balanceOf(feeTo), 1_250_000, "fee recipient received fee");
        assertEq(escrow.vaultBalance(payer), 2_000 * 1e6 - 250 * 1e6, "vault debited");
    }

    function testAmountOverCapRejected() public {
        uint256 id = _invoice(500_100_000, 50); // $500.10 > $500.00 cap
        (bool ok, uint32 bits,) = escrow.preview(id);
        assertFalse(ok, "preview must fail");
        assertEq(bits, 1, "bit 1 = amount check");
        (bool paid, uint32 b2) = escrow.attemptPay(id);
        assertFalse(paid, "over-cap payment must not settle");
        assertEq(b2, 1, "diagnostic bit 1");
        assertEq(usd.balanceOf(payee), 0, "payee got nothing");
    }

    function testAmountExactlyAtCapPasses() public {
        uint256 id = _invoice(500 * 1e6, 100); // exactly $500.00, fee exactly 1%
        (bool paid,) = escrow.attemptPay(id);
        assertTrue(paid, "boundary values pass");
    }

    function testFeeOverCapRejected() public {
        uint256 id = _invoice(100 * 1e6, 101); // 1.01% fee
        (bool paid, uint32 bits) = escrow.attemptPay(id);
        assertFalse(paid, "fee over cap must not settle");
        assertEq(bits, 2, "bit 2 = fee check");
    }

    function testUnverifiedPayeeRejected() public {
        address stranger = address(0x57A6);
        vm.prank(stranger);
        escrow.registerPayee("Unverified LLC"); // tier stays 0
        vm.prank(payer);
        uint256 id = escrow.createInvoice(stranger, 100 * 1e6, 50, keccak256("x"));
        (bool paid, uint32 bits) = escrow.attemptPay(id);
        assertFalse(paid, "unverified payee must not be paid");
        assertEq(bits, 8, "bit 8 = tier check");
    }

    function testCooldownEnforced() public {
        uint256 id1 = _invoice(100 * 1e6, 50);
        (bool paid1,) = escrow.attemptPay(id1);
        assertTrue(paid1, "first payment settles");

        uint256 id2 = _invoice(100 * 1e6, 50);
        vm.warp(T0 + 59);
        (bool paid2, uint32 bits) = escrow.attemptPay(id2);
        assertFalse(paid2, "59s later must be blocked");
        assertEq(bits, 4, "bit 4 = cooldown check");

        vm.warp(T0 + 60);
        (bool paid3,) = escrow.attemptPay(id2);
        assertTrue(paid3, "60s later passes");
    }

    function testMultipleFailuresCombineBits() public {
        address stranger = address(0x57A6);
        vm.prank(stranger);
        escrow.registerPayee("Unverified LLC");
        vm.prank(payer);
        // over amount cap AND over fee cap AND unverified payee -> bits 1|2|8 = 11
        uint256 id = escrow.createInvoice(stranger, 900 * 1e6, 500, keccak256("x"));
        (bool paid, uint32 bits) = escrow.attemptPay(id);
        assertFalse(paid, "must not settle");
        assertEq(bits, 11, "combined diagnostic bits 1+2+8");
    }

    function testPayRevertsWithBits() public {
        uint256 id = _invoice(600 * 1e6, 50);
        vm.expectRevert(abi.encodeWithSelector(GatePayEscrow.PolicyRejected.selector, uint32(1)));
        escrow.pay(id);
    }

    function testCappingNeverFlipsVerdict() public view {
        // A gigantic amount encodes as 65535 and still fails the <= 5000 circuit.
        bytes memory enc = escrow.encode16(1_000_000_000);
        assertEq(uint8(enc[0]), 0xFF, "capped low byte");
        assertEq(uint8(enc[1]), 0xFF, "capped high byte");
        bytes memory r = proc.eval(0, enc);
        assertEq(uint8(r[0]) & 1, 0, "capped huge amount still rejected by circuit 0");
    }

    function testPolicyCannotChangeAfterLock() public {
        uint256[4] memory other = [uint256(0), 0, 0, 0];
        vm.expectRevert(GatePayEscrow.PolicyAlreadyLocked.selector);
        escrow.setPolicy(other);
    }

    function testWithdrawUnspentVault() public {
        uint256 before = usd.balanceOf(payer);
        vm.prank(payer);
        escrow.withdraw(500 * 1e6);
        assertEq(usd.balanceOf(payer), before + 500 * 1e6, "withdrawal returned funds");
        assertEq(escrow.vaultBalance(payer), 1_500 * 1e6, "vault reduced");
    }

    function testInsufficientVaultReverts() public {
        uint256 id = _invoice(500 * 1e6, 0);
        vm.prank(payer);
        escrow.withdraw(1_600 * 1e6); // leave only 400 in vault
        vm.expectRevert(GatePayEscrow.InsufficientVault.selector);
        escrow.attemptPay(id);
    }

    function testCancelledInvoiceCannotPay() public {
        uint256 id = _invoice(100 * 1e6, 50);
        vm.prank(payer);
        escrow.cancelInvoice(id);
        vm.expectRevert(GatePayEscrow.InvoiceNotOpen.selector);
        escrow.attemptPay(id);
    }

    function testPaidInvoiceCannotPayTwice() public {
        uint256 id = _invoice(100 * 1e6, 50);
        (bool paid,) = escrow.attemptPay(id);
        assertTrue(paid, "first pay settles");
        vm.expectRevert(GatePayEscrow.InvoiceNotOpen.selector);
        escrow.attemptPay(id);
    }
}
