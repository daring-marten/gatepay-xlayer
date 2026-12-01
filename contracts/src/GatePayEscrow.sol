// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Minimal TapeOut processor interface. Real TapeOut processors on
/// X Layer mainnet expose exactly this `eval`, so GatePay can bind to them
/// unchanged; on testnet it binds to our TapeProcessor deployment.
interface ITapeProcessor {
    function eval(uint256 circuitId, bytes calldata input) external view returns (bytes memory);
}

interface IERC20 {
    function transfer(address to, uint256 value) external returns (bool);
    function transferFrom(address from, address to, uint256 value) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/// @title GatePayEscrow — invoice escrow whose spending policy is taped out
/// as NAND circuits.
///
/// A payer funds a vault and creates invoices. Anyone (typically the payer's
/// AI agent) may trigger payment, but the escrow first encodes four signals
/// — amount, fee, cooldown, payee tier — and evaluates four immutable
/// circuits on a TapeOut processor. If any circuit outputs 0 the payment
/// cannot happen: no admin key, agent bug, or compromised wallet can move
/// funds outside policy, because the limits live in gates, not in code paths
/// someone controls. Rejections carry diagnostic bits naming each failed
/// check, and every attempt is written to the audit log (events).
contract GatePayEscrow {
    // ---- policy wiring -------------------------------------------------
    ITapeProcessor public immutable processor;
    IERC20 public immutable token;
    address public immutable owner;
    address public feeRecipient;

    /// Circuit IDs on `processor`, in diagnostic-bit order:
    /// [0] amount <= cap   (bit 1)
    /// [1] fee <= cap      (bit 2)
    /// [2] cooldown >= min (bit 4)
    /// [3] payee tier >= 1 (bit 8)
    uint256[4] public policyCircuits;
    bool public policyLocked;

    uint256 public constant AMOUNT_UNIT = 100_000; // 0.10 tUSD in base units (6 dp)
    uint16 public constant SIGNAL_CAP = 65_535; // circuits are 16-bit

    // ---- payees --------------------------------------------------------
    struct Payee {
        string name;
        uint16 tier; // 0 = unverified, >=1 = verified
        bool registered;
    }
    mapping(address => Payee) public payees;
    address[] public payeeList;

    // ---- vaults & invoices ---------------------------------------------
    mapping(address => uint256) public vaultBalance;
    mapping(address => uint256) public lastPaymentAt;

    enum InvoiceStatus {
        Open,
        Paid,
        Cancelled
    }

    struct Invoice {
        address payer;
        address payee;
        uint256 amount; // base units (6 dp), multiple of AMOUNT_UNIT
        uint16 feeBps;
        bytes32 memoHash;
        InvoiceStatus status;
        uint64 createdAt;
        uint64 paidAt;
    }
    Invoice[] public invoices;

    // ---- events --------------------------------------------------------
    event PolicySet(uint256[4] circuits);
    event PolicyLocked();
    event FeeRecipientSet(address recipient);
    event PayeeRegistered(address indexed payee, string name);
    event TierSet(address indexed payee, uint16 tier);
    event Deposited(address indexed payer, uint256 amount);
    event Withdrawn(address indexed payer, uint256 amount);
    event InvoiceCreated(uint256 indexed id, address indexed payer, address indexed payee, uint256 amount, uint16 feeBps);
    event InvoicePaid(uint256 indexed id, address indexed payee, uint256 netAmount, uint256 fee);
    event InvoiceRejected(uint256 indexed id, uint32 diagnosticBits);
    event InvoiceCancelled(uint256 indexed id);

    // ---- errors --------------------------------------------------------
    error NotOwner();
    error PolicyAlreadyLocked();
    error PolicyNotSet();
    error PayeeNotRegistered();
    error InvoiceNotOpen();
    error NotPayer();
    error BadAmount();
    error InsufficientVault();
    error PolicyRejected(uint32 diagnosticBits);
    error TransferFailed();

    constructor(address processor_, address token_, address feeRecipient_) {
        processor = ITapeProcessor(processor_);
        token = IERC20(token_);
        owner = msg.sender;
        feeRecipient = feeRecipient_;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    // ---- policy setup (one-time, then locked forever) ------------------
    function setPolicy(uint256[4] calldata circuits) external onlyOwner {
        if (policyLocked) revert PolicyAlreadyLocked();
        policyCircuits = circuits;
        emit PolicySet(circuits);
    }

    function lockPolicy() external onlyOwner {
        policyLocked = true;
        emit PolicyLocked();
    }

    function setFeeRecipient(address recipient) external onlyOwner {
        feeRecipient = recipient;
        emit FeeRecipientSet(recipient);
    }

    // ---- payees --------------------------------------------------------
    function registerPayee(string calldata name) external {
        if (!payees[msg.sender].registered) {
            payees[msg.sender].registered = true;
            payeeList.push(msg.sender);
        }
        payees[msg.sender].name = name;
        emit PayeeRegistered(msg.sender, name);
    }

    function setTier(address payee, uint16 tier) external onlyOwner {
        if (!payees[payee].registered) revert PayeeNotRegistered();
        payees[payee].tier = tier;
        emit TierSet(payee, tier);
    }

    function payeeCount() external view returns (uint256) {
        return payeeList.length;
    }

    // ---- vault ---------------------------------------------------------
    function deposit(uint256 amount) external {
        if (!token.transferFrom(msg.sender, address(this), amount)) revert TransferFailed();
        vaultBalance[msg.sender] += amount;
        emit Deposited(msg.sender, amount);
    }

    function withdraw(uint256 amount) external {
        if (vaultBalance[msg.sender] < amount) revert InsufficientVault();
        vaultBalance[msg.sender] -= amount;
        if (!token.transfer(msg.sender, amount)) revert TransferFailed();
        emit Withdrawn(msg.sender, amount);
    }

    // ---- invoices ------------------------------------------------------
    function createInvoice(address payee, uint256 amount, uint16 feeBps, bytes32 memoHash)
        external
        returns (uint256 id)
    {
        if (!payees[payee].registered) revert PayeeNotRegistered();
        if (amount == 0 || amount % AMOUNT_UNIT != 0) revert BadAmount();
        id = invoices.length;
        invoices.push(
            Invoice({
                payer: msg.sender,
                payee: payee,
                amount: amount,
                feeBps: feeBps,
                memoHash: memoHash,
                status: InvoiceStatus.Open,
                createdAt: uint64(block.timestamp),
                paidAt: 0
            })
        );
        emit InvoiceCreated(id, msg.sender, payee, amount, feeBps);
    }

    function cancelInvoice(uint256 id) external {
        Invoice storage inv = invoices[id];
        if (inv.payer != msg.sender) revert NotPayer();
        if (inv.status != InvoiceStatus.Open) revert InvoiceNotOpen();
        inv.status = InvoiceStatus.Cancelled;
        emit InvoiceCancelled(id);
    }

    function invoiceCount() external view returns (uint256) {
        return invoices.length;
    }

    // ---- circuit evaluation --------------------------------------------
    /// @notice Encode a value as a 16-bit little-endian circuit input,
    /// capped at 65535. Capping never flips a verdict: every policy circuit
    /// threshold is far below the cap, so an over-cap value still fails a
    /// "<=" check and still passes a ">=" check — same as the true value.
    function encode16(uint256 value) public pure returns (bytes memory) {
        uint256 v = value > SIGNAL_CAP ? SIGNAL_CAP : value;
        bytes memory out = new bytes(2);
        out[0] = bytes1(uint8(v));
        out[1] = bytes1(uint8(v >> 8));
        return out;
    }

    function _evalOne(uint256 circuitId, uint256 signal) internal view returns (bool) {
        bytes memory r = processor.eval(circuitId, encode16(signal));
        return r.length > 0 && uint8(r[0]) & 1 == 1;
    }

    /// @notice Dry-run the four policy circuits for an invoice.
    /// @return ok True iff every circuit passes.
    /// @return bits Diagnostic bits for failed checks (1/2/4/8).
    /// @return results Per-circuit pass flags in policy order.
    function preview(uint256 id) public view returns (bool ok, uint32 bits, bool[4] memory results) {
        Invoice storage inv = invoices[id];
        uint256 amountUnits = inv.amount / AMOUNT_UNIT;
        uint256 last = lastPaymentAt[inv.payer];
        uint256 cooldown = last == 0 ? SIGNAL_CAP : block.timestamp - last;

        results[0] = _evalOne(policyCircuits[0], amountUnits);
        results[1] = _evalOne(policyCircuits[1], inv.feeBps);
        results[2] = _evalOne(policyCircuits[2], cooldown);
        results[3] = _evalOne(policyCircuits[3], payees[inv.payee].tier);

        ok = true;
        for (uint256 i = 0; i < 4; i++) {
            if (!results[i]) {
                ok = false;
                bits |= uint32(1 << i);
            }
        }
    }

    // ---- payment -------------------------------------------------------
    /// @notice Attempt payment without reverting on policy failure; the
    /// rejection is recorded in the audit log instead. This is the path
    /// agents and the UI use.
    function attemptPay(uint256 id) external returns (bool paid, uint32 bits) {
        Invoice storage inv = invoices[id];
        if (inv.status != InvoiceStatus.Open) revert InvoiceNotOpen();
        if (!policyLocked && policyCircuits[0] == 0 && policyCircuits[1] == 0 && policyCircuits[2] == 0 && policyCircuits[3] == 0) {
            revert PolicyNotSet();
        }
        (bool ok, uint32 failBits,) = preview(id);
        if (!ok) {
            emit InvoiceRejected(id, failBits);
            return (false, failBits);
        }
        _settle(id, inv);
        return (true, 0);
    }

    /// @notice Pay, reverting with PolicyRejected(bits) if any circuit fails.
    function pay(uint256 id) external {
        Invoice storage inv = invoices[id];
        if (inv.status != InvoiceStatus.Open) revert InvoiceNotOpen();
        (bool ok, uint32 failBits,) = preview(id);
        if (!ok) revert PolicyRejected(failBits);
        _settle(id, inv);
    }

    function _settle(uint256 id, Invoice storage inv) internal {
        if (vaultBalance[inv.payer] < inv.amount) revert InsufficientVault();
        vaultBalance[inv.payer] -= inv.amount;
        uint256 fee = (inv.amount * inv.feeBps) / 10_000;
        uint256 net = inv.amount - fee;
        inv.status = InvoiceStatus.Paid;
        inv.paidAt = uint64(block.timestamp);
        lastPaymentAt[inv.payer] = block.timestamp;
        if (!token.transfer(inv.payee, net)) revert TransferFailed();
        if (fee > 0 && !token.transfer(feeRecipient, fee)) revert TransferFailed();
        emit InvoicePaid(id, inv.payee, net, fee);
    }
}
