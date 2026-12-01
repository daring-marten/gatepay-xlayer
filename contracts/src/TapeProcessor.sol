// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title TapeProcessor — a TapeOut-compatible NAND circuit processor.
/// @notice Stores immutable combinational circuits as NAND netlists and
/// evaluates them on-chain. The interface mirrors real TapeOut processors:
/// `eval(circuitId, input)` takes little-endian packed input bits (LSB first)
/// and returns little-endian packed output bits. Evaluation is a pure read:
/// circuits cannot call out, move funds, or change state — they only compute.
///
/// Netlist format: nodes 0..inputWidth-1 are input bits; each gate is a pair
/// of uint16 node indices (little-endian) whose NAND becomes the next node.
/// A gate may only reference earlier nodes, so evaluation is a single
/// forward pass. Once created, a circuit can never be modified ("taped out").
contract TapeProcessor {
    struct Circuit {
        string name;
        uint16 inputWidth;
        uint16 outputWidth;
        uint16 gateCount;
        bytes packedGates; // gateCount * 4 bytes: (a:uint16 LE, b:uint16 LE)
        uint16[] outputs; // node indices that form the output bits
        address creator;
        uint64 createdAt;
    }

    uint16 public constant MAX_NODES = 256;

    Circuit[] private _circuits;

    event CircuitCreated(
        uint256 indexed circuitId,
        string name,
        uint16 inputWidth,
        uint16 outputWidth,
        uint16 gateCount,
        address indexed creator
    );

    error InvalidNetlist();
    error UnknownCircuit(uint256 circuitId);
    error BadInputLength(uint256 expected, uint256 got);

    /// @notice Tape out a new immutable circuit. Returns its circuit ID.
    function createCircuit(
        string calldata name,
        uint16 inputWidth,
        uint16 outputWidth,
        bytes calldata packedGates,
        uint16[] calldata outputs
    ) external returns (uint256 circuitId) {
        if (inputWidth == 0 || outputWidth == 0) revert InvalidNetlist();
        if (packedGates.length % 4 != 0) revert InvalidNetlist();
        uint256 gateCount = packedGates.length / 4;
        uint256 totalNodes = uint256(inputWidth) + gateCount;
        if (totalNodes > MAX_NODES) revert InvalidNetlist();
        if (outputs.length != outputWidth) revert InvalidNetlist();

        // Every gate must reference strictly earlier nodes (forward-only DAG).
        bytes memory gates = packedGates;
        for (uint256 g = 0; g < gateCount; g++) {
            uint16 a = _u16le(gates, g * 4);
            uint16 b = _u16le(gates, g * 4 + 2);
            uint256 limit = uint256(inputWidth) + g;
            if (a >= limit || b >= limit) revert InvalidNetlist();
        }
        for (uint256 i = 0; i < outputs.length; i++) {
            if (outputs[i] >= totalNodes) revert InvalidNetlist();
        }

        circuitId = _circuits.length;
        Circuit storage c = _circuits.push();
        c.name = name;
        c.inputWidth = inputWidth;
        c.outputWidth = outputWidth;
        c.gateCount = uint16(gateCount);
        c.packedGates = packedGates;
        for (uint256 i = 0; i < outputs.length; i++) c.outputs.push(outputs[i]);
        c.creator = msg.sender;
        c.createdAt = uint64(block.timestamp);

        emit CircuitCreated(circuitId, name, inputWidth, outputWidth, uint16(gateCount), msg.sender);
    }

    /// @notice Evaluate a circuit. Pure read — safe to call from anywhere.
    /// @param input Little-endian packed input bits (bit i of the value is node i).
    /// @return Little-endian packed output bits.
    function eval(uint256 circuitId, bytes calldata input) external view returns (bytes memory) {
        if (circuitId >= _circuits.length) revert UnknownCircuit(circuitId);
        Circuit storage c = _circuits[circuitId];
        uint256 expected = (uint256(c.inputWidth) + 7) / 8;
        if (input.length != expected) revert BadInputLength(expected, input.length);

        // Node values live in a 256-bit mask: bit n = value of node n.
        uint256 mask = 0;
        for (uint256 i = 0; i < c.inputWidth; i++) {
            uint256 bit = (uint256(uint8(input[i >> 3])) >> (i & 7)) & 1;
            mask |= bit << i;
        }
        bytes memory gates = c.packedGates;
        for (uint256 g = 0; g < c.gateCount; g++) {
            uint256 a = _u16le(gates, g * 4);
            uint256 b = _u16le(gates, g * 4 + 2);
            uint256 va = (mask >> a) & 1;
            uint256 vb = (mask >> b) & 1;
            uint256 out = 1 - (va & vb); // NAND
            mask |= out << (uint256(c.inputWidth) + g);
        }

        uint256 outBytes = (uint256(c.outputWidth) + 7) / 8;
        bytes memory result = new bytes(outBytes);
        for (uint256 i = 0; i < c.outputWidth; i++) {
            uint256 bit = (mask >> c.outputs[i]) & 1;
            if (bit == 1) result[i >> 3] = bytes1(uint8(result[i >> 3]) | uint8(1 << (i & 7)));
        }
        return result;
    }

    function circuitCount() external view returns (uint256) {
        return _circuits.length;
    }

    function circuitInfo(uint256 circuitId)
        external
        view
        returns (
            string memory name,
            uint16 inputWidth,
            uint16 outputWidth,
            uint16 gateCount,
            uint16[] memory outputs,
            address creator,
            uint64 createdAt
        )
    {
        if (circuitId >= _circuits.length) revert UnknownCircuit(circuitId);
        Circuit storage c = _circuits[circuitId];
        return (c.name, c.inputWidth, c.outputWidth, c.gateCount, c.outputs, c.creator, c.createdAt);
    }

    /// @notice Raw packed netlist, for off-chain simulators and auditors.
    function circuitNetlist(uint256 circuitId) external view returns (bytes memory) {
        if (circuitId >= _circuits.length) revert UnknownCircuit(circuitId);
        return _circuits[circuitId].packedGates;
    }

    function _u16le(bytes memory data, uint256 offset) internal pure returns (uint16) {
        return uint16(uint8(data[offset])) | (uint16(uint8(data[offset + 1])) << 8);
    }
}
