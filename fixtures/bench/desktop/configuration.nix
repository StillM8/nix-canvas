{ config, lib, pkgs, ... }: {
  fileSystems."/" = { device = "/dev/sda1"; fsType = "ext4"; };
  boot.loader.grub.enable = true;
  boot.loader.grub.devices = [ "/dev/sda" ];
  system.stateVersion = "26.11";
  networking.hostName = "bench-desktop";
  services.xserver.enable = true;
  environment.systemPackages = with pkgs; [ firefox git ];
}
