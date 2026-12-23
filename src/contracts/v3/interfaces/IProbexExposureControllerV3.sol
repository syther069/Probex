// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

interface IProbexExposureControllerV3 {
    function isExposurePaused(address market) external view returns (bool);
    function increaseExposure(address market, uint256 amount) external;
    function decreaseExposure(address market, uint256 amount) external;
}
