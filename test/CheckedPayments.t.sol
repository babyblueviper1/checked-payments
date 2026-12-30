// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;
import {CheckedPayments} from "../src/CheckedPayments.sol";

interface Vm {
    function warp(uint256) external;
    function deal(address, uint256) external;
    function prank(address) external;
    function etch(address, bytes calldata) external;
    function expectRevert(bytes4) external;
}

/// Accepts everything: only for the paths where the signature is not the subject. Real signatures: test/simulate.py.
contract AlwaysYes { fallback() external { assembly { mstore(0, 1) return(0, 32) } } }
contract Refuses { receive() external payable { revert(); } }
/// Tries to be paid twice from inside its own payment.
contract Greedy {
    CheckedPayments v; uint256 id; bytes pk; bytes sig; bool public tried; bool public second;
    constructor(CheckedPayments v_) { v = v_; }
    function arm(uint256 i, bytes calldata p, bytes calldata s) external { id = i; pk = p; sig = s; }
    receive() external payable { if (!tried) { tried = true; try v.release(id, bytes32("v"), pk, sig) { second = true; } catch {} } }
}

contract CheckedPaymentsTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    CheckedPayments v; bytes pk = new bytes(1952); bytes sig = new bytes(3309);
    address payable payer = payable(address(0xA11CE)); address payable to = payable(address(0xB0B)); uint64 exp;

    function setUp() public { v = new CheckedPayments(); vm.warp(1000); exp = 2000; vm.deal(payer, 10 ether); vm.etch(v.ML_DSA_65(), type(AlwaysYes).runtimeCode); }
    function hold(address payable r) internal returns (uint256) { bytes32 k = sha256(pk); vm.prank(payer); return v.hold{value: 1 ether}(r, bytes32("p"), k, exp); } // the hash first: sha256 is itself a call and would use up the prank

    function test_refund_after_expiry_returns_all_once() public {
        uint256 id = hold(to); vm.warp(2001); vm.prank(payer); v.refund(id); require(payer.balance == 10 ether && address(v).balance == 0);
        vm.prank(payer); vm.expectRevert(CheckedPayments.NotHeld.selector); v.refund(id);
        vm.expectRevert(CheckedPayments.NotHeld.selector); v.release(id, bytes32("v"), pk, sig);
    }
    function test_no_refund_at_the_expiry_itself() public { uint256 id = hold(to); vm.warp(2000); vm.prank(payer); vm.expectRevert(CheckedPayments.TooEarly.selector); v.refund(id); }
    function test_release_at_the_expiry_itself() public { uint256 id = hold(to); vm.warp(2000); v.release(id, bytes32("v"), pk, sig); require(to.balance == 1 ether); }
    function test_no_release_after_expiry() public { uint256 id = hold(to); vm.warp(2001); vm.expectRevert(CheckedPayments.TooLate.selector); v.release(id, bytes32("v"), pk, sig); }
    function test_only_the_payer_gets_a_refund() public { uint256 id = hold(to); vm.warp(2001); vm.expectRevert(CheckedPayments.NotPayer.selector); v.refund(id); }
    function test_no_refund_after_payment() public { uint256 id = hold(to); v.release(id, bytes32("v"), pk, sig); vm.warp(2001); vm.prank(payer); vm.expectRevert(CheckedPayments.NotHeld.selector); v.refund(id); }
    function test_recipient_that_refuses_leaves_it_refundable() public {
        uint256 id = hold(payable(address(new Refuses()))); vm.expectRevert(CheckedPayments.TransferFailed.selector); v.release(id, bytes32("v"), pk, sig);
        vm.warp(2001); vm.prank(payer); v.refund(id); require(payer.balance == 10 ether);
    }
    function test_reentry_pays_once() public {
        Greedy g = new Greedy(v); hold(to); uint256 id = hold(payable(address(g))); g.arm(id, pk, sig); v.release(id, bytes32("v"), pk, sig);
        require(g.tried() && !g.second() && address(g).balance == 1 ether && address(v).balance == 1 ether);
    }
    function test_chain_without_the_precompile_never_pays() public { uint256 id = hold(to); vm.etch(v.ML_DSA_65(), ""); vm.expectRevert(CheckedPayments.BadSignature.selector); v.release(id, bytes32("v"), pk, sig); }
}
