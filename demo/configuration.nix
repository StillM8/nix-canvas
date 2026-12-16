{ config, lib, pkgs, ... }: {
  fileSystems."/" = {
    device = "/dev/sda1";
    fsType = "ext4";
  };
  boot.loader.grub.enable = true;
  boot.loader.grub.devices = [ "/dev/sda" ];
  system.stateVersion = "26.11";

  networking.hostName = "renamed-by-ui";
  networking.firewall.allowedTCPPorts = [ 22 80 ];

  services.openssh.enable = true;
  services.openssh.ports = [ 22 ];

  environment.systemPackages = with pkgs; [ git curl ];
}
