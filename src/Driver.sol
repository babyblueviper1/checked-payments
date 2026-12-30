// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;
import {CheckedPayments} from "./CheckedPayments.sol";
/// Only for simulation: plays the payer in one eth_call. Never deployed.
contract Driver {
    CheckedPayments constant V = CheckedPayments(address(0xC0DE));
    function digest(address payable to, bytes32 purpose, bytes32 rk, uint64 exp, bytes32 verdict, uint256 amt, uint256 skip) external returns (bytes32) {
        for (uint256 i; i < skip; ++i) V.hold{value: amt}(to, purpose, rk, exp);
        return V.approvalDigest(V.hold{value: amt}(to, purpose, rk, exp), verdict);
    }
    struct Args { address payable to; bytes32 purpose; bytes32 rk; uint64 exp; bytes32 verdict; uint256 amt; uint256 skip; uint8 mode; }
    function run(Args calldata a, bytes calldata pk, bytes calldata sig) external returns (uint256 paid, uint256 gasUsed) {
        for (uint256 i; i < a.skip; ++i) V.hold{value: a.amt}(a.to, a.purpose, a.rk, a.exp);
        uint256 id = V.hold{value: a.amt}(a.to, a.purpose, a.rk, a.exp);
        if (a.mode == 2) { V.refund(id); return (0, 0); }
        uint256 b = a.to.balance; uint256 g = gasleft();
        V.release(id, a.verdict, pk, sig); gasUsed = g - gasleft();
        if (a.mode == 1) V.release(id, a.verdict, pk, sig);
        paid = a.to.balance - b;
    }
}
