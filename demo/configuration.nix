{ config, lib, pkgs, ... }: {
  fileSystems."/" = {
    device = "/dev/sda1";
    fsType = "ext4";
  };
  boot.loader.grub.enable = true;
  boot.loader.grub.devices = [ "/dev/sda" ];
  system.stateVersion = "26.11";

  networking.hostName = "demo-machine";

  # The fleet metadata, so the Fleet view has something to show. It is a
  # declared freeform option, so it carries the machine's name, its roles
  # and its tags.
  environment.etc."nixcanvas-fleet".text =
    builtins.readFile ./fleet/demo-01.txt;
  environment.etc."nixcanvas-fleet-2".text =
    builtins.readFile ./fleet/demo-02.txt;
  networking.firewall.allowedTCPPorts = [ 22 80 ];

  services.openssh.enable = true;
  services.openssh.ports = [ 22 ];

  environment.systemPackages = with pkgs; [ git curl ];
}
