// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Minimal Foundry cheatcode interface (subset used by GatePay tests).
interface Vm {
    function prank(address msgSender) external;
    function warp(uint256 newTimestamp) external;
    function expectRevert(bytes calldata revertData) external;
    function expectRevert(bytes4 revertData) external;
    function expectEmit(bool checkTopic1, bool checkTopic2, bool checkTopic3, bool checkData) external;
}

/// @notice Tiny assertion helpers — no external test framework dependency.
abstract contract TestLite {
    Vm internal constant vm = Vm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);

    event log_named_uint(string key, uint256 val);

    function assertTrue(bool cond, string memory msg_) internal pure {
        require(cond, msg_);
    }

    function assertFalse(bool cond, string memory msg_) internal pure {
        require(!cond, msg_);
    }

    function assertEq(uint256 a, uint256 b, string memory msg_) internal pure {
        require(a == b, msg_);
    }

    function assertEq(address a, address b, string memory msg_) internal pure {
        require(a == b, msg_);
    }
}
